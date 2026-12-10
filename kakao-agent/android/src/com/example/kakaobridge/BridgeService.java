package com.example.kakaobridge;

import android.app.Notification;
import android.app.Person;
import android.app.PendingIntent;
import android.app.RemoteInput;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.os.Parcelable;
import android.service.notification.NotificationListenerService;
import android.service.notification.StatusBarNotification;
import android.util.Log;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * 카카오톡 알림을 받아 PC 서버로 보내고, 서버가 돌려준 답을 그 알림의 '답장' 기능으로 보낸다.
 * 화면을 건드리지 않는다. 기본 서버 주소 10.0.2.2는 에뮬레이터에서 본 PC(호스트)이다.
 * 서버 주소는 앱 화면에서 바꿀 수 있다(업무 봇 8787, 친구 봇 8788 처럼 기기마다 다르게).
 * 서버가 먼저 보낼 말(아침 날씨, 공지 등)은 /outbox에서 받아, 그 방에서 마지막으로 받은 알림의 답장 버튼으로 보낸다.
 */
public class BridgeService extends NotificationListenerService {
    static final String TAG = "KakaoBridge";
    static final String KAKAO = "com.kakao.talk";
    static final String DEFAULT_SERVER = "http://10.0.2.2:8787";

    /** 앱 화면에서 저장한 서버 주소(끝의 / 없이). 없으면 기본값 */
    static String server(Context c) {
        String s = c.getSharedPreferences("bridge", MODE_PRIVATE).getString("server", DEFAULT_SERVER);
        return s.replaceAll("/+$", "");
    }

    // 메시지마다 바로 서버로 보낸다. 서버가 방별로 모았다가 마지막 메시지에만 답을 돌려준다
    private final ExecutorService worker = Executors.newCachedThreadPool();
    // 방 번호 → 그 방에서 마지막으로 받은 답장 버튼. 알림이 사라져도 버튼(PendingIntent)은 카톡이 취소하기 전까지 쓸 수 있다
    private final Map<String, Notification.Action> replies = new ConcurrentHashMap<>();
    private volatile Thread poller;

    @Override
    public void onListenerConnected() {
        // 앱이 다시 떴을 때 남아 있는 카톡 알림에서 답장 버튼을 되찾는다
        try {
            for (StatusBarNotification s : getActiveNotifications()) {
                if (!KAKAO.equals(s.getPackageName()) || (s.getNotification().flags & Notification.FLAG_GROUP_SUMMARY) != 0) continue;
                keepReply(s, findReply(s.getNotification()));
            }
        } catch (Exception e) {
            Log.w(TAG, "남은 알림 읽기 실패: " + e);
        }
        synchronized (this) {
            if (poller == null || !poller.isAlive()) {
                poller = new Thread(this::pollOutbox, "outbox");
                poller.setDaemon(true);
                poller.start();
            }
        }
    }

    // 리스너가 끊기면 묻기를 멈춘다. 다시 연결되면 onListenerConnected가 새로 시작한다
    @Override
    public void onListenerDisconnected() {
        stopPolling();
    }

    @Override
    public void onDestroy() {
        stopPolling();
        super.onDestroy();
    }

    private synchronized void stopPolling() {
        if (poller != null) poller.interrupt();
        poller = null;
    }

    private void keepReply(StatusBarNotification sbn, Notification.Action reply) {
        String id = sbn.getTag() != null ? sbn.getTag() : sbn.getNotification().getShortcutId();
        if (id != null && reply != null) replies.put(id, reply);
    }

    @Override
    public void onNotificationPosted(StatusBarNotification sbn) {
        if (!KAKAO.equals(sbn.getPackageName())) return;
        Notification n = sbn.getNotification();
        Bundle ex = n.extras;
        if (ex == null) return;

        Notification.Action reply = findReply(n);
        CharSequence title = ex.getCharSequence(Notification.EXTRA_TITLE);
        CharSequence text = ex.getCharSequence(Notification.EXTRA_TEXT);
        CharSequence sub = ex.getCharSequence(Notification.EXTRA_SUB_TEXT);
        CharSequence conv = ex.getCharSequence(Notification.EXTRA_CONVERSATION_TITLE);
        boolean group = ex.getBoolean(Notification.EXTRA_IS_GROUP_CONVERSATION, false);
        Parcelable[] msgs = ex.getParcelableArray(Notification.EXTRA_MESSAGES);

        // 알림 구조 기록(내용은 빼고 이름·개수만). 카톡이 단톡방 알림을 어떻게 담는지 확인용
        Log.i(TAG, "알림 id=" + sbn.getId() + " tag=" + sbn.getTag() + " summary=" + ((n.flags & Notification.FLAG_GROUP_SUMMARY) != 0)
                + " title=" + title + " sub=" + sub + " conv=" + conv + " group=" + group
                + " msgs=" + (msgs == null ? 0 : msgs.length) + " reply=" + (reply != null)
                + " shortcut=" + n.getShortcutId());

        // 요약 알림(여러 방 묶음)은 건너뛴다. 실제 메시지는 개별 알림에 있다
        if ((n.flags & Notification.FLAG_GROUP_SUMMARY) != 0) return;
        if (text == null && msgs == null) return;
        keepReply(sbn, reply);

        // 방은 알림 태그(카톡 채팅방 번호)로 구분한다. 이름 없는 단톡방은 제목에 보낸 사람이 오기 때문이다.
        // 방 이름은 conversationTitle이나 subText에 있을 때만 쓰고, 1:1은 보낸 사람이 곧 방이다
        String roomId = sbn.getTag() != null ? sbn.getTag() : n.getShortcutId();
        String room = conv != null ? conv.toString() : (sub != null ? sub.toString() : (group ? "" : String.valueOf(title)));
        JSONArray list = new JSONArray();
        // 한 알림에 여러 사람의 메시지가 쌓여 온다. 전부 보내고 서버가 이미 본 것은 거른다
        if (msgs != null) {
            for (Parcelable p : msgs) {
                if (!(p instanceof Bundle)) continue;
                Bundle b = (Bundle) p;
                CharSequence mt = b.getCharSequence("text");
                if (mt == null) continue;
                CharSequence who = null;
                Person person = b.getParcelable("sender_person", Person.class);
                if (person != null) who = person.getName();
                if (who == null) who = b.getCharSequence("sender");
                try {
                    JSONObject m = new JSONObject();
                    m.put("sender", who == null ? JSONObject.NULL : who.toString()); // null = 이 계정이 보낸 말
                    m.put("text", mt.toString());
                    m.put("time", b.getLong("time"));
                    Bundle mx = b.getBundle("extras");
                    if (mx != null && mx.containsKey("chatLogId")) m.put("logId", String.valueOf(mx.getLong("chatLogId")));
                    list.put(m);
                } catch (Exception ignored) {}
            }
        }
        String sender = String.valueOf(title);
        String body = text == null ? "" : text.toString();
        long when = n.when;

        worker.execute(() -> handle(roomId, room, sender, body, group, when, list, reply));
    }

    private void handle(String roomId, String room, String sender, String body, boolean group, long when, JSONArray list, Notification.Action reply) {
        try {
            JSONObject ev = new JSONObject();
            ev.put("roomId", roomId == null ? JSONObject.NULL : roomId);
            ev.put("room", room);
            ev.put("sender", sender);
            ev.put("text", body);
            ev.put("group", group);
            ev.put("when", when);
            ev.put("messages", list);
            ev.put("canReply", reply != null);
            // 서버는 답을 한 줄씩 보낸다(검색 전 "찾아볼게요" → 검색 뒤 답). 줄마다 바로 카톡으로 보낸다
            post(server(this) + "/event", ev, res -> {
                String answer = res.optString("reply", "");
                if (!answer.isEmpty() && reply != null) send(reply, answer);
            });
        } catch (Exception e) {
            Log.w(TAG, "처리 실패: " + e);
        }
    }

    private static Notification.Action findReply(Notification n) {
        if (n.actions == null) return null;
        for (Notification.Action a : n.actions) {
            RemoteInput[] ri = a.getRemoteInputs();
            if (ri != null && ri.length > 0) return a;
        }
        return null;
    }

    private void send(Notification.Action action, String message) throws PendingIntent.CanceledException {
        Intent intent = new Intent();
        Bundle results = new Bundle();
        for (RemoteInput ri : action.getRemoteInputs()) results.putCharSequence(ri.getResultKey(), message);
        RemoteInput.addResultsToIntent(action.getRemoteInputs(), intent, results);
        action.actionIntent.send(this, 0, intent);
        Log.i(TAG, "답장 보냄 (" + message.length() + "자)");
    }

    // 서버에 먼저 보낼 말이 있는지 계속 묻는다. 서버는 보낼 말이 생길 때까지 최대 25초 붙잡고 있다가 답한다
    private void pollOutbox() {
        Thread me = Thread.currentThread();
        while (poller == me && !me.isInterrupted()) {
            try {
                HttpURLConnection c = (HttpURLConnection) new URL(server(this) + "/outbox").openConnection();
                c.setConnectTimeout(3000);
                c.setReadTimeout(40000);
                JSONObject job = null;
                try {
                    int code = c.getResponseCode();
                    if (code != 200 && code != 204) throw new Exception("HTTP " + code); // 서버가 옛 버전이면 쉬었다가 다시
                    if (code == 200) {
                        try (BufferedReader in = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
                            StringBuilder b = new StringBuilder();
                            for (String l; (l = in.readLine()) != null;) b.append(l);
                            job = new JSONObject(b.toString());
                        }
                    }
                } finally {
                    c.disconnect();
                }
                // 멈춘 뒤 받아 온 글은 보내지 않는다. 서버가 답을 못 받으면 다음 알림 때 다시 보낸다
                if (job == null || poller != me) continue;
                String roomId = job.getString("roomId");
                Notification.Action a = replies.get(roomId);
                String why = "";
                if (a == null) why = "no-action";
                else try {
                    send(a, job.getString("text"));
                } catch (Exception e) {
                    why = String.valueOf(e);
                    replies.remove(roomId, a); // 카톡이 취소한 버튼은 버린다
                }
                JSONObject ack = new JSONObject().put("id", job.getString("id")).put("ok", why.isEmpty()).put("why", why);
                post(server(this) + "/outbox/ack", ack, o -> {});
            } catch (Exception e) {
                Log.w(TAG, "outbox 실패: " + e);
                try { Thread.sleep(5000); } catch (InterruptedException ie) { return; }
            }
        }
    }

    interface Line { void accept(JSONObject o) throws Exception; }

    private static void post(String url, JSONObject body, Line onLine) throws Exception {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(3000);
        c.setReadTimeout(120000); // 봇이 생각하는 시간
        c.setRequestMethod("POST");
        c.setDoOutput(true);
        c.setRequestProperty("Content-Type", "application/json; charset=utf-8");
        try (OutputStream o = c.getOutputStream()) {
            o.write(body.toString().getBytes(StandardCharsets.UTF_8));
        }
        try (BufferedReader in = new BufferedReader(new InputStreamReader(c.getInputStream(), StandardCharsets.UTF_8))) {
            for (String l; (l = in.readLine()) != null;) {
                if (!l.trim().isEmpty()) onLine.accept(new JSONObject(l));
            }
        } finally {
            c.disconnect();
        }
    }
}
