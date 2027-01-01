package app.bionicphone;

import android.app.*;
import android.content.*;
import org.json.JSONObject;

/** Sends the answer you chose in a notification. */
public class AnswerReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        PendingResult wait = goAsync();
        SharedPreferences prefs = c.getSharedPreferences("pc", Context.MODE_PRIVATE);
        NotificationManager nm = c.getSystemService(NotificationManager.class);
        int code = i.getIntExtra("code", 0);
        nm.notify(code, note(c, "Sending your answer", "").setProgress(0, 0, true).build());
        new Thread(() -> {
            String problem = null;
            try {
                Pcs.One pc = Pcs.get(prefs, i.getStringExtra("pc"));
                if (pc == null) throw new java.io.IOException("removed");
                Pc.answer(prefs, pc, new JSONObject().put("project", i.getStringExtra("project")).put("id", i.getStringExtra("id")).put("key", i.getStringExtra("key")).put("choice", i.getIntExtra("choice", 1)).toString());
            } catch (Pc.Refused e) { problem = why(e.getMessage());
            } catch (Exception e) { problem = "Your PC hasn't confirmed the answer. Open the app to check."; }
            if (problem == null) nm.cancel(code); else nm.notify(code, note(c, "Check your answer", problem).build());
            wait.finish();
        }).start();
    }
    private static String why(String error) {
        switch (error == null ? "" : error) {
            case "changed": return "This question was already answered or has changed.";
            case "answersoff": return "Your PC doesn't allow answers from here, so the question is still waiting. Open the app to see how to change that.";
            case "nosubmit": return "Bionic didn't take the answer, so nothing was allowed or refused. Open the app to try again.";
            case "unsure": return "Bionic still shows the question. Open the app to check.";
            default: return "Your PC didn't accept the answer. Open the app to check.";
        }
    }
    private static Notification.Builder note(Context c, String title, String text) {
        return new Notification.Builder(c, "ask").setSmallIcon(R.drawable.note).setContentTitle(title).setContentText(text).setStyle(new Notification.BigTextStyle().bigText(text)).setOnlyAlertOnce(true).setAutoCancel(true).setColor(c.getColor(R.color.accent))
                .setContentIntent(PendingIntent.getActivity(c, 7, new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), PendingIntent.FLAG_IMMUTABLE));
    }
}
