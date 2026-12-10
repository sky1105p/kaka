package com.example.kakaobridge;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.provider.Settings;
import android.text.InputType;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.widget.Toast;

/** 알림 접근 권한 상태를 보여 주고, 권한 화면으로 보내 주고, 서버 주소를 바꾸게 해 준다. */
public class MainActivity extends Activity {
    private TextView status;
    private EditText server;

    @Override
    protected void onCreate(Bundle b) {
        super.onCreate(b);
        LinearLayout box = new LinearLayout(this);
        box.setOrientation(LinearLayout.VERTICAL);
        box.setPadding(48, 96, 48, 48);
        status = new TextView(this);
        status.setTextSize(18);
        Button open = new Button(this);
        open.setText("알림 접근 권한 설정");
        open.setOnClickListener(v -> startActivity(new Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)));

        TextView label = new TextView(this);
        label.setText("\n서버 주소 (업무 봇 :8787, 친구 봇 :8788)");
        server = new EditText(this);
        server.setSingleLine(true);
        server.setInputType(InputType.TYPE_TEXT_VARIATION_URI);
        server.setText(BridgeService.server(this));
        Button save = new Button(this);
        save.setText("서버 주소 저장");
        save.setOnClickListener(v -> {
            String s = server.getText().toString().trim();
            if (!s.startsWith("http://") && !s.startsWith("https://")) s = "http://" + s;
            getSharedPreferences("bridge", MODE_PRIVATE).edit().putString("server", s).apply();
            server.setText(BridgeService.server(this));
            Toast.makeText(this, "저장했어요. 다음 알림부터 이 주소로 보냅니다.", Toast.LENGTH_SHORT).show();
            refresh();
        });

        box.addView(status);
        box.addView(open);
        box.addView(label);
        box.addView(server);
        box.addView(save);
        setContentView(box);
    }

    @Override
    protected void onResume() {
        super.onResume();
        refresh();
    }

    private void refresh() {
        String on = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
        boolean ok = on != null && on.contains(getPackageName());
        status.setText(ok ? "알림 접근: 켜짐\n서버: " + BridgeService.server(this) : "알림 접근: 꺼짐 — 아래 버튼으로 켜 주세요");
    }
}
