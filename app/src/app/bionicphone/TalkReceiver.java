package app.bionicphone;

import android.content.*;

/** The Mute and End buttons on the conversation notification. They only pass a word to MainActivity; the page itself decides what it means, exactly as if its own button had been tapped. */
public class TalkReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context c, Intent i) {
        String action = i == null ? null : i.getAction();
        if (TalkService.ACTION_MUTE.equals(action)) MainActivity.askTalk(c, "bgMute");
        else if (TalkService.ACTION_END.equals(action)) MainActivity.askTalk(c, "bgEnd");
    }
}
