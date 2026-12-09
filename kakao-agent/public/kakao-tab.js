// 카톡 업무 탭 위젯
// 업무일지 앱에 붙이는 법:
//   <div id="kakao-tab"></div>
//   <script src="http://localhost:8787/kakao-tab.js"></script>
//   <script>
//     KakaoTab.mount(document.getElementById('kakao-tab'), {
//       token: '서버 data/token.txt 의 값',
//       onAdd: items => items.forEach(it => 기존할일추가함수({ title: it.title, memo: it.memo }))
//     });
//   </script>
(function () {
  'use strict';
  const API = (document.currentScript && new URL(document.currentScript.src).origin) || 'http://localhost:8787';

  const css = `
  .kt{font:14px/1.5 system-ui,-apple-system,"Malgun Gothic",sans-serif;color:#222}
  .kt-bar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:10px}
  .kt-bar select,.kt-bar input[type=search]{padding:5px 8px;border:1px solid #ccc;border-radius:6px}
  .kt-btn{padding:6px 12px;border:0;border-radius:6px;background:#3b5bdb;color:#fff;cursor:pointer}
  .kt-btn.sub{background:#e9ecef;color:#333}
  .kt-btn:disabled{opacity:.4;cursor:default}
  .kt-warn{background:#fff3bf;padding:6px 10px;border-radius:6px;margin-bottom:8px}
  .kt-room{margin:14px 0 4px;font-weight:600;color:#555}
  .kt-row{display:flex;gap:10px;padding:8px 10px;border:1px solid #eee;border-radius:8px;margin-bottom:6px;background:#fff}
  .kt-row.task{border-left:4px solid #fab005}
  .kt-row.added{opacity:.45}
  .kt-meta{font-size:12px;color:#888}
  .kt-sender{font-weight:600;margin-right:6px}
  .kt-text{white-space:pre-wrap;word-break:break-word}
  .kt-ai{font-size:12px;color:#2b8a3e;margin-top:2px}
  .kt-empty{color:#999;padding:20px;text-align:center}`;

  function el(tag, attrs, ...kids) {
    const e = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') e.className = v;
      else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) e.setAttribute(k, v === true ? '' : v);
    }
    for (const k of kids.flat(Infinity)) if (k != null) e.append(k);
    return e;
  }
  const fmt = t => new Date(t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });

  function mount(root, opts = {}) {
    if (!document.getElementById('kt-style')) document.head.append(el('style', { id: 'kt-style' }, css));
    const headers = { 'X-Kakao-Token': opts.token || '' };
    const state = { roomNames: {}, messages: [], selected: new Set(), room: '', sender: '', onlyTasks: true, showDone: false, q: '', error: null };

    async function load() {
      try {
        const r = await fetch(API + '/api/messages', { headers });
        if (r.status === 401) throw new Error('token');
        const j = await r.json();
        state.roomNames = j.roomNames || {};
        state.messages = j.messages.map(m => ({ ...m, room: roomLabel(m) })).sort((a, b) => b.when - a.when);
        state.error = null;
      } catch (e) {
        state.error = e.message === 'token'
          ? '토큰이 맞지 않습니다. 서버의 data/token.txt 값을 확인하세요.'
          : '카톡 업무 서버(server.mjs)에 연결할 수 없습니다. PC에서 실행 중인지 확인하세요.';
      }
      render();
    }

    async function setStatus(ids, status) {
      await fetch(API + '/api/messages/status', {
        method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids, status }),
      });
      state.selected.clear();
      await load();
    }

    async function addSelected() {
      const items = state.messages.filter(m => state.selected.has(m.id)).map(m => ({
        id: m.id,
        title: m.task || m.text.split('\n')[0].slice(0, 80),
        memo: `[카톡 ${m.room}] ${m.sender} (${fmt(m.when)})${m.due ? ' / 기한: ' + m.due : ''}\n${m.text}`,
        room: m.room, sender: m.sender, due: m.due, when: m.when, text: m.text,
      }));
      if (!items.length) return;
      if (opts.onAdd) await opts.onAdd(items);
      else {
        try { await navigator.clipboard.writeText(items.map(i => '- ' + i.title + ' (' + i.sender + ')').join('\n')); } catch {}
        alert(items.length + '건을 처리 완료로 표시하고 클립보드에 복사했습니다.\n(업무일지 앱에 연결하면 할일 목록에 바로 들어갑니다)');
      }
      await setStatus(items.map(i => i.id), 'added');
    }

    // 이름 없는 단톡방은 방 번호로 구분하고, 알고 있는 이름이 있으면 그걸 쓴다
    function roomLabel(m) {
      return m.room || state.roomNames[m.roomId] || (m.group ? '이름 없는 단톡방 #' + String(m.roomId).slice(-4) : m.sender);
    }

    function visible() {
      return state.messages.filter(m =>
        (state.showDone || m.status === 'new') &&
        (!state.onlyTasks || m.isTask) &&
        (!state.room || m.room === state.room) &&
        (!state.sender || m.sender === state.sender) &&
        (!state.q || (m.text + m.sender).includes(state.q)));
    }

    function render() {
      const rooms = [...new Set(state.messages.map(m => m.room))];
      const senders = [...new Set(state.messages.filter(m => !state.room || m.room === state.room).map(m => m.sender))];
      const list = visible();
      const byRoom = {};
      for (const m of list) (byRoom[m.room] = byRoom[m.room] || []).push(m);

      const opt = (v, cur, label) => el('option', { value: v, selected: v === cur }, label || v);
      const bar = el('div', { class: 'kt-bar' },
        el('select', { onchange: e => { state.room = e.target.value; state.sender = ''; render(); } },
          opt('', state.room, '모든 방'), rooms.map(r => opt(r, state.room))),
        el('select', { onchange: e => { state.sender = e.target.value; render(); } },
          opt('', state.sender, '모든 사람'), senders.map(s => opt(s, state.sender))),
        el('input', { type: 'search', placeholder: '검색', value: state.q, onchange: e => { state.q = e.target.value; render(); } }),
        el('label', {}, el('input', { type: 'checkbox', checked: state.onlyTasks, onchange: e => { state.onlyTasks = e.target.checked; render(); } }), ' 업무만'),
        el('label', {}, el('input', { type: 'checkbox', checked: state.showDone, onchange: e => { state.showDone = e.target.checked; render(); } }), ' 처리한 것도'),
        el('button', { class: 'kt-btn', disabled: !state.selected.size, onclick: addSelected }, `할일에 추가 (${state.selected.size})`),
        el('button', { class: 'kt-btn sub', disabled: !state.selected.size, onclick: () => setStatus([...state.selected], 'ignored') }, '무시'),
        el('button', { class: 'kt-btn sub', onclick: load }, '새로고침'));

      const body = list.length ? Object.entries(byRoom).map(([room, ms]) => [
        el('div', { class: 'kt-room' }, `💬 ${room} (${ms.length})`),
        ms.map(m => el('label', { class: 'kt-row' + (m.isTask ? ' task' : '') + (m.status !== 'new' ? ' added' : '') },
          el('input', {
            type: 'checkbox', checked: state.selected.has(m.id),
            onchange: e => { e.target.checked ? state.selected.add(m.id) : state.selected.delete(m.id); render(); },
          }),
          el('div', {},
            el('div', {}, el('span', { class: 'kt-sender' }, m.sender), el('span', { class: 'kt-meta' }, fmt(m.when) + (m.status === 'added' ? ' · 할일 추가됨' : m.status === 'ignored' ? ' · 무시함' : ''))),
            el('div', { class: 'kt-text' }, m.text),
            m.task ? el('div', { class: 'kt-ai' }, `🤖 ${m.task}${m.due ? ' · 기한 ' + m.due : ''}`) : null))),
      ]) : el('div', { class: 'kt-empty' }, '표시할 메시지가 없습니다');

      root.replaceChildren(el('div', { class: 'kt' }, state.error ? el('div', { class: 'kt-warn' }, '⚠ ' + state.error) : null, bar, body));
    }

    load();
    const timer = setInterval(load, opts.refreshMs || 5000);
    return { reload: load, destroy: () => clearInterval(timer) };
  }

  window.KakaoTab = { mount };
})();
