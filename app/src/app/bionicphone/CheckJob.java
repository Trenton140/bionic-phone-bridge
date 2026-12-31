package app.bionicphone;

import android.app.*;
import android.app.job.*;
import android.content.*;
import java.util.*;
import org.json.*;

/** Looks in about every 15 minutes, for what starts or happens at the computer while the app is closed: a question, or a chat that finished. */
public class CheckJob extends JobService {
    private Thread work;
    static void plan(Context c, boolean on) {
        JobScheduler s = c.getSystemService(JobScheduler.class);
        if (!on) { s.cancel(1); return; }
        if (s.getPendingJob(1) == null) s.schedule(new JobInfo.Builder(1, new ComponentName(c, CheckJob.class)).setPeriodic(15 * 60000).setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY).setPersisted(true).build());
    }
    @Override public boolean onStartJob(JobParameters j) {
        SharedPreferences p = getSharedPreferences("pc", MODE_PRIVATE), seen = getSharedPreferences("seen", MODE_PRIVATE);
        if (!p.getBoolean("notify", false) || MainActivity.showing || WatchService.on()) return false;
        work = new Thread(() -> {
            NotificationManager nm = getSystemService(NotificationManager.class); WatchService.channels(this);
            List<Pcs.One> all = Pcs.all(p);
            for (Pcs.One pc : all) try {
                JSONObject d = Pc.get(p, pc, "/api/watch"); String on = all.size() > 1 ? " on " + pc.name : "";
                Set<String> asked = new HashSet<>(), was = seen.getStringSet("asks" + pc.id, Collections.emptySet());
                JSONArray a = d.getJSONArray("asks");
                for (int i = 0; i < a.length(); i++) { JSONObject q = a.getJSONObject(i); asked.add(q.getString("key")); if (!was.contains(q.getString("key"))) WatchService.tell(this, nm, pc, "ask", q, "The model needs your answer" + on, q.optString("text")); }
                Map<String, JSONObject> now = WatchService.byId(d.getJSONArray("working")), recent = WatchService.byId(d.getJSONArray("recent"));
                for (String id : seen.getStringSet("work" + pc.id, Collections.emptySet())) if (!now.containsKey(id) && recent.containsKey(id)) { boolean waits = false; for (int i = 0; i < a.length(); i++) waits |= id.equals(a.getJSONObject(i).optString("id")); if (!waits) WatchService.tell(this, nm, pc, "done", recent.get(id), recent.get(id).optString("title", "The model finished"), recent.get(id).optString("preview")); }
                seen.edit().putStringSet("asks" + pc.id, asked).putStringSet("work" + pc.id, new HashSet<>(now.keySet())).apply();
            } catch (Exception ignored) { } // the computer is off or out of reach: nothing to report
            jobFinished(j, false);
        });
        work.start();
        return true;
    }
    @Override public boolean onStopJob(JobParameters j) { if (work != null) work.interrupt(); return false; }
}
