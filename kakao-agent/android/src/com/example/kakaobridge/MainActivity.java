package com.example.kakaobridge;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.provider.Settings;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

/** 알림 접근 권한 상태를 보여 주고, 권한 화면으로 보내 주기만 한다. */
public class MainActivity extends Activity {
    private TextView status;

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
        box.addView(status);
        box.addView(open);
        setContentView(box);
    }

    @Override
    protected void onResume() {
        super.onResume();
        String on = Settings.Secure.getString(getContentResolver(), "enabled_notification_listeners");
        boolean ok = on != null && on.contains(getPackageName());
        status.setText(ok ? "알림 접근: 켜짐\n서버: " + BridgeService.SERVER : "알림 접근: 꺼짐 — 아래 버튼으로 켜 주세요");
    }
}
