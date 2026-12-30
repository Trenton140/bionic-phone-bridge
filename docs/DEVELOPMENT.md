# How it works, and building it yourself

```
Android app  --HTTPS, port 8788-->  bridge (Node.js)  -->  Bionic's chat database (read only)
                                                      -->  Bionic's window (typing and clicking)
                                                      -->  LM Studio (loading models, status)
```

- The bridge has no npm packages. The screens are in `bridge/ui` and are served by the bridge, so most changes need no new APK.
- It reads chats from Bionic's SQLite files and never writes to them.
- It sends messages through Bionic's own message box, using the DevTools port that the "Bionic for phone" shortcut opens on this PC.
- The Android app handles pairing, notifications, voice input and downloads, and shows the bridge's pages.

| File | What it does |
|---|---|
| `bridge/bridge.mjs` | Server, pairing, reading chats |
| `bridge/sender.mjs`, `choose.mjs`, `controls.mjs` | Sending, choosing a model, and other actions in Bionic's window |
| `bridge/live.mjs` | The answer being written, and Bionic's questions |
| `bridge/model.mjs`, `Load-Model.ps1` | Loading and unloading models |
| `bridge/moved.mjs`, `summary.mjs` | Moving a chat to another computer |
| `bridge/machine.mjs` | Settings from `machine.json` |
| `bridge/GpuTemps.cs` | Temperatures, fans and battery |

## Try changes safely

Set another port. Without `--lan`, only this PC can connect:

```powershell
cd bridge
$env:BIONIC_PHONE_PORT = '8789'
node bridge.mjs
```

The Android app always uses port 8788, so a bridge on another port is for testing on the PC only.

## Build the app

You need JDK 17 or newer and the Android SDK with `build-tools;36.1.0` and `platforms;android-36`. In Git Bash:

```bash
export JAVA_HOME="/c/path/to/your/jdk"
bash app/build.sh
```

The first build makes your own signing key in `app/signing`. Keep it, and never commit it. An APK signed with your key can't be installed over the one from Releases; uninstall that one first.
