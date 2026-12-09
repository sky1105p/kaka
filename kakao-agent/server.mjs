// 카톡 업무 에이전트 서버 — 설명서의 최소 서버(받기·답하기·먼저 보내기)에
// "업무 메시지 저장 → 카톡 업무 탭 → 할일 추가"를 붙였다. Node 20+ 표준 모듈만 쓴다.
//
// 폰(브리지 앱)용 — 브라우저 요청은 거절
//   POST /event        폰이 카톡 알림을 보낸다. 답은 NDJSON 한 줄씩({"reply": "..."})
//   GET  /outbox       폰이 "먼저 보낼 글 있어요?"라고 묻는다(최대 25초 붙잡음, 없으면 204)
//   POST /outbox/ack   폰이 먼저 보내기 결과를 알린다
//   POST /outbox/push  이 PC에서 직접 아무 방에 글을 넣는다 (curl)
// 업무일지 탭용 — X-Kakao-Token 헤더가 맞아야 한다
//   GET  /api/messages          저장된 메시지 목록
//   POST /api/messages/status   {ids:[...], status:"added"|"ignored"|"new"}
//   GET  /  , /kakao-tab.js     카톡 업무 화면
//
// 실행: node server.mjs
//   ECHO=1   Claude 없이 받은 말을 따라 한다(받기·보내기 시험용, REPLY=1 과 함께)
//   REPLY=1  호출어(CALL)가 들어간 메시지에 Claude가 답한다. 기본은 꺼짐 = 업무 캐치만
//   AI=1     메시지마다 claude -p 로 업무인지 판정한다. 기본은 키워드 판정
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const PORT = +process.env.PORT || 8787;
const DEBOUNCE_MS = 1500;          // 잇달아 오는 메시지를 잠깐 모았다가 한 번에 답한다
const PHONE_WAIT_MS = 110000;      // 폰은 120초까지 기다린다. 그보다 늦은 답은 버린다
const CALL = new RegExp(process.env.CALL || "비서야|@봇"); // 이 말이 들어간 메시지에만 답한다
const SYSTEM = "너는 카카오톡 단톡방의 친절한 비서야. 짧게 해요체로 답해. 마크다운 쓰지 마.";
const REPLY = !!process.env.REPLY;
const USE_AI = !!process.env.AI;
const AI_MODEL = process.env.AI_MODEL || "haiku"; // 업무 판정은 가벼운 모델로 충분하다
const IS_WIN = process.platform === "win32";

// ---- 저장소 (data/messages.json) ---------------------------------------------
const DATA = path.join(DIR, "data");
fs.mkdirSync(DATA, { recursive: true });
const DB_FILE = path.join(DATA, "messages.json");
let db = { messages: [] };
try { db = JSON.parse(fs.readFileSync(DB_FILE, "utf8")); } catch { /* 처음 실행 */ }
let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    fs.writeFileSync(DB_FILE + ".tmp", JSON.stringify(db, null, 1));
    fs.renameSync(DB_FILE + ".tmp", DB_FILE);
  }, 300);
}

// 업무일지 탭이 쓰는 비밀값. 처음 실행할 때 만들고, 아무 웹사이트나 카톡 내용을 읽어 가지 못하게 한다
const TOKEN_FILE = path.join(DATA, "token.txt");
if (!fs.existsSync(TOKEN_FILE)) fs.writeFileSync(TOKEN_FILE, crypto.randomBytes(18).toString("base64url"));
const TOKEN = fs.readFileSync(TOKEN_FILE, "utf8").trim();

// ---- Claude ---------------------------------------------------------------
// claude -p: 세션 없이 1회 부르고 끝난다. 도구·MCP를 싣지 않아 빠르다
function claudeOnce(args, prompt, timeoutMs = 60000) {
  return new Promise(resolve => {
    // 윈도우에서는 claude 가 claude.cmd 라서 셸을 거친다. 그래서 프롬프트는 인자 말고 stdin 으로 넘긴다
    const q = a => (IS_WIN ? `"${a}"` : a); // 셸을 거칠 때 빈 값·띄어쓰기가 사라지지 않게 감싼다
    const p = spawn("claude", ["-p", "--output-format", "json", "--tools", q(""), "--no-session-persistence", ...args.map(q)],
      { stdio: ["pipe", "pipe", "pipe"], shell: IS_WIN });
    let out = "";
    p.stdout.setEncoding("utf8");
    p.stdout.on("data", d => (out += d));
    p.on("error", e => { console.error("claude 실행 실패:", e.message); resolve(""); });
    const kill = setTimeout(() => p.kill(), timeoutMs);
    p.on("close", () => {
      clearTimeout(kill);
      try { resolve(String(JSON.parse(out).result || "").trim()); } catch { resolve(""); }
    });
    p.stdin.end(prompt);
  });
}

function askClaude(prompt) {
  if (process.env.ECHO) return Promise.resolve(`(따라 말하기) ${prompt.split("\n").pop()}`);
  return claudeOnce(["--system-prompt", SYSTEM], prompt);
}

// ---- 업무 판정 ---------------------------------------------------------------
const TASK_WORDS = [
  "해주세요", "해 주세요", "해줘", "해주", "부탁", "요청", "까지", "마감", "확인", "체크",
  "보내", "전달", "공유", "제출", "처리", "검토", "수정", "준비", "정리", "연락", "회신",
  "일정", "미팅", "회의", "견적", "발주", "입금", "결제", "계약", "오늘 중", "내일", "급",
];
const looksLikeTask = text => TASK_WORDS.some(w => text.includes(w));

const aiQueue = [];
let aiBusy = false;
async function judgeQueue() {
  if (aiBusy) return;
  aiBusy = true;
  while (aiQueue.length) {
    const m = aiQueue.shift();
    const out = await claudeOnce(["--model", AI_MODEL],
      "업무용 카카오톡 메시지 하나를 보고, 누군가에게 할 일을 요청·지시·약속하는 내용이면 업무로 본다.\n" +
      'JSON 한 줄로만 답하라: {"isTask":true|false,"task":"할 일 한 문장(업무 아니면 빈 문자열)","due":"기한(없으면 빈 문자열)"}\n\n' +
      `방: ${m.room}\n보낸 사람: ${m.sender}\n메시지: ${m.text}`, 30000);
    const j = out.match(/\{[\s\S]*\}/);
    if (j) {
      try {
        const r = JSON.parse(j[0]);
        Object.assign(m, { isTask: !!r.isTask, task: r.task || "", due: r.due || "", judgedBy: "ai" });
        save();
      } catch { /* 키워드 판정 유지 */ }
    }
  }
  aiBusy = false;
}

function store(r, ev, m) {
  const msg = {
    id: crypto.createHash("sha1").update(`${r.id}|${m.logId || `${m.time}|${m.sender}|${m.text}`}`).digest("hex").slice(0, 16),
    roomId: r.id,
    room: ev.room || "",            // 이름 없는 단톡방은 빈 값
    group: !!ev.group,
    sender: m.sender,
    text: m.text,
    when: m.time || ev.when || Date.now(),
    receivedAt: Date.now(),
    isTask: looksLikeTask(m.text), task: "", due: "", judgedBy: "keyword",
    status: "new",                  // new | added | ignored
  };
  if (ev.room) r.name = ev.room;
  db.messages.push(msg);
  console.log(`[${ev.room || r.id}] ${m.sender}: ${m.text.replace(/\n/g, " ")}${msg.isTask ? "  ← 업무?" : ""}`);
  if (USE_AI) { aiQueue.push(msg); judgeQueue(); }
  save();
}

// ---- 방 상태 ----------------------------------------------------------------
const rooms = new Map(); // roomId → { seen: Set, history: [], pending, timer, busy }
const room = id => rooms.get(id) || rooms.set(id, { id, seen: new Set(), history: [], pending: null, timer: null, busy: false }).get(id);

// 서버를 다시 켜도 이미 저장한 메시지를 또 저장하지 않게, 방별 본 목록을 되살린다
for (const m of db.messages) room(m.roomId).seen.add(m.id);

function onEvent(ev, done, say) {
  const r = room(ev.roomId || ev.room);
  if (ev.canReply) { buttonAt[r.id] = Date.now(); retryWaiting(r.id); }
  // 카톡은 한 알림에 최근 메시지 여러 개를 쌓아 다시 보낸다. 메시지 번호(logId)로 이미 본 것을 거른다.
  // sender가 null이면 이 계정(봇)이 보낸 말이다
  const list = (ev.messages?.length ? ev.messages : [{ sender: ev.sender, text: ev.text, time: ev.when }]).filter(m => m.sender);
  const fresh = [];
  for (const m of list) {
    const key = crypto.createHash("sha1").update(`${r.id}|${m.logId || `${m.time}|${m.sender}|${m.text}`}`).digest("hex").slice(0, 16);
    if (r.seen.has(key)) continue;
    r.seen.add(key);
    r.history.push(`${m.sender}: ${m.text}`);
    fresh.push(m);
    store(r, ev, m);
  }
  if (r.seen.size > 5000) r.seen = new Set([...r.seen].slice(-3000));
  r.history = r.history.slice(-30);
  const calls = REPLY ? fresh.filter(m => CALL.test(m.text)) : [];
  if (!calls.length) { done(""); return; }
  // 앞서 기다리던 요청은 빈 답으로 끝내고, 이번 요청(가장 새 알림의 답장 버튼)으로 한 번에 답한다
  if (r.pending) r.pending.done("");
  r.pending = { ev, done, say, at: Date.now(), calls };
  clearTimeout(r.timer);
  r.timer = setTimeout(() => { r.timer = null; run(r); }, DEBOUNCE_MS);
}

async function run(r) {
  const req = r.pending;
  if (!req || r.busy) return;
  r.pending = null;
  r.busy = true;
  let reply = "";
  try {
    const last = req.calls[req.calls.length - 1];
    reply = await askClaude(`최근 대화:\n${r.history.join("\n")}\n\n방금 ${last.sender}님이 불렀어요. 답할 말만 쓰세요.\n${last.text}`);
    if (Date.now() - req.at > PHONE_WAIT_MS) reply = "";
  } finally {
    if (reply) r.history.push(`봇: ${reply}`);
    req.done(reply);
    r.busy = false;
    if (r.pending && !r.timer) run(r);
  }
}

// ---- 먼저 보내기 (outbox) ----------------------------------------------------
const outbox = [];   // { id, roomId, text, until, state: new|sent|waiting, sentAt }
let pollers = [];
const buttonAt = {}; // 방 → 답장 버튼이 있는 알림이 마지막으로 온 시각

function enqueue(roomId, text, ttlMs = 3600e3) {
  outbox.push({ id: crypto.randomUUID(), roomId: String(roomId), text, until: Date.now() + ttlMs, state: "new" });
  flush();
}
function retryWaiting(roomId) {
  for (const o of outbox) if (o.roomId === roomId && o.state === "waiting") o.state = "new";
  flush();
}
function flush() {
  const now = Date.now();
  for (let i = outbox.length - 1; i >= 0; i--) {
    const o = outbox[i];
    if (o.until < now) outbox.splice(i, 1);
    else if (o.state === "sent" && now - o.sentAt > 60000) o.state = "waiting";
  }
  while (pollers.length) {
    const o = outbox.find(x => x.state === "new");
    if (!o) break;
    const p = pollers.shift();
    clearTimeout(p.timer);
    o.state = "sent";
    o.sentAt = now;
    p.res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify({ id: o.id, roomId: o.roomId, text: o.text }));
  }
}
setInterval(flush, 30000);

function onAck({ id, ok, why }) {
  const i = outbox.findIndex(x => x.id === id);
  if (i < 0) return;
  const o = outbox[i];
  if (ok) { outbox.splice(i, 1); console.log(`먼저 보냄 → ${o.roomId}`); return; }
  // 버튼이 없었으면(no-action) 그 방에 다음 알림이 올 때 다시 보낸다. 그사이 새 버튼이 생겼으면 바로 다시
  o.state = (buttonAt[o.roomId] || 0) > o.sentAt ? "new" : "waiting";
  console.log(`먼저 보내기 보류(${why}) → ${o.state}`);
  flush();
}

// ---- HTTP ------------------------------------------------------------------
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`, `10.0.2.2:${PORT}`]);
// 브라우저가 보낸 요청은 폰용 주소에서 받지 않는다: 아무 웹페이지나 단톡방에 글을 넣게 하는 길을 막는다
const fromBrowser = req => req.headers.origin || req.headers["sec-fetch-site"];
const readJson = req => new Promise(ok => { let b = ""; req.setEncoding("utf8"); req.on("data", c => (b += c)); req.on("end", () => { try { ok(JSON.parse(b || "{}")); } catch { ok(null); } }); });
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET,POST", "Access-Control-Allow-Headers": "Content-Type, X-Kakao-Token" };
const json = (res, code, obj) => res.writeHead(code, { ...cors, "Content-Type": "application/json; charset=utf-8" }).end(JSON.stringify(obj));
const safeEq = (a, b) => a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

http.createServer(async (req, res) => {
  // 다른 Host 로 들어온 요청(DNS 리바인딩)은 받지 않는다
  if (!HOSTS.has(String(req.headers.host || ""))) return res.writeHead(403).end();
  let url;
  try { url = new URL(req.url, "http://x"); } catch { return res.writeHead(400).end(); }

  // ---- 업무일지 탭용 화면 ----
  if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/kakao-tab.js")) {
    const file = url.pathname === "/" ? "index.html" : "kakao-tab.js";
    let body = fs.readFileSync(path.join(DIR, "public", file), "utf8");
    // 같은 PC에서 연 화면에만 토큰을 넣어 준다. 다른 사이트는 이 응답을 읽을 수 없다(CORS 없음)
    if (file === "index.html") body = body.replace("__TOKEN__", TOKEN);
    return res.writeHead(200, { "Content-Type": file.endsWith(".js") ? "text/javascript; charset=utf-8" : "text/html; charset=utf-8" }).end(body);
  }

  // ---- 업무일지 탭용 API: 토큰 필요 ----
  if (url.pathname.startsWith("/api/")) {
    if (req.method === "OPTIONS") return res.writeHead(204, cors).end();
    if (!safeEq(String(req.headers["x-kakao-token"] || ""), TOKEN)) return json(res, 401, { error: "token" });
    if (req.method === "GET" && url.pathname === "/api/messages") {
      const since = +(url.searchParams.get("since") || 0);
      const roomNames = Object.fromEntries([...rooms.values()].filter(r => r.name).map(r => [r.id, r.name]));
      return json(res, 200, { messages: db.messages.filter(m => m.receivedAt > since), roomNames });
    }
    if (req.method === "POST" && url.pathname === "/api/messages/status") {
      const body = await readJson(req);
      if (!body || !["new", "added", "ignored"].includes(body.status) || !Array.isArray(body.ids)) return json(res, 400, { error: "bad request" });
      const ids = new Set(body.ids);
      let n = 0;
      for (const m of db.messages) if (ids.has(m.id)) { m.status = body.status; n++; }
      save();
      return json(res, 200, { updated: n });
    }
    return json(res, 404, { error: "not found" });
  }

  // ---- 폰(브리지 앱)용: 브라우저 요청 거절 ----
  if (fromBrowser(req)) return res.writeHead(403).end();
  if (req.method === "GET" && url.pathname === "/outbox") {
    const p = { res, timer: setTimeout(() => { pollers = pollers.filter(x => x !== p); res.writeHead(204).end(); }, 25000) };
    res.on("close", () => { clearTimeout(p.timer); pollers = pollers.filter(x => x !== p); });
    pollers.push(p);
    return flush();
  }
  const body = await readJson(req);
  if (!body) return res.writeHead(400).end();
  if (req.method === "POST" && url.pathname === "/outbox/ack") { onAck(body); return res.writeHead(200).end(); }
  if (req.method === "POST" && url.pathname === "/outbox/push") {
    if (!body.roomId || !body.text) return res.writeHead(400).end();
    enqueue(body.roomId, body.text);
    return res.writeHead(200).end();
  }
  if (req.method === "POST" && url.pathname === "/event") {
    if (!(body.roomId || body.room)) return res.writeHead(400).end();
    let ended = false;
    const head = () => { if (!res.headersSent) res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" }); };
    return onEvent(body,
      reply => { if (ended) return; ended = true; head(); res.end(JSON.stringify({ reply }) + "\n"); },
      text => { if (ended) return; head(); res.write(JSON.stringify({ reply: text }) + "\n"); });
  }
  res.writeHead(404).end();
}).listen(PORT, "127.0.0.1", () => {
  console.log(`카톡 업무 에이전트 127.0.0.1:${PORT}`);
  console.log(`  카톡 업무 화면: http://localhost:${PORT}/`);
  console.log(`  업무일지 앱 연결 토큰: data/token.txt`);
  console.log(`  답하기: ${REPLY ? (process.env.ECHO ? "따라 말하기" : "Claude") : "끔"} / 업무 판정: ${USE_AI ? "Claude " + AI_MODEL : "키워드"}`);
});
