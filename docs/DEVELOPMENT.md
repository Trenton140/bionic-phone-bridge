# How it works, and building it yourself

```
Android app  --HTTPS, port 8788-->  bridge (Node.js)  -->  Bionic's chat database (read only)
                                                      -->  Bionic's window (typing and clicking)
Tray program  --starts it, JSON lines--^              -->  LM Studio (loading models, conversations)
```

- No packages: the bridge, the Android app and the tray program use only what Node.js, Android and Windows bring themselves.
- Chats are read from Bionic's SQLite files and never written there. Messages go through Bionic's own message box, using the DevTools port of phone mode.
- Bionic's buttons are found by their words, looked up in Bionic's own translation files, so any of its languages works.
- The app's screens are in `bridge/ui`. They are packed into the app, and a newer bridge sends newer ones, so most changes need no new app.

| File | What it does |
|---|---|
| `bridge/bridge.mjs` | Server, pairing, reading chats, the connection with the tray program |
| `bridge/sender.mjs`, `choose.mjs`, `controls.mjs`, `live.mjs` | Everything in Bionic's window |
| `bridge/lang.mjs` | The words of Bionic's window in its language |
| `bridge/addons.mjs` | Skills and MCP connections |
| `bridge/bionic.mjs`, `check.mjs` | Opening and restarting Bionic, and the setup check |
| `bridge/model.mjs`, `talk.mjs`, `voice.mjs` | Models, conversations, Gemini voices |
| `bridge/cert.mjs`, `qr.mjs`, `paths.mjs` | The certificate, QR codes, where files are |
| `bridge/ui` | The app's screens. `more.js`: chats on the phone. `talk.js`: voice |
| `tray` | The program next to the clock (`Tray.cs` and others) and the installer (`Setup.cs`) |
| `app` | The Android app |

## Run it from the source

With Node.js 22.13 or newer, open `Start-Bridge.cmd`. It shows the QR code in its window. Settings go to `%LOCALAPPDATA%\Bionic Phone Bridge\data`.

To try changes next to the installed version, use another port and folder. Without `--lan`, only this PC can connect:

```powershell
$env:BIONIC_PHONE_PORT = '8789'; $env:BIONIC_PHONE_DATA = "$env:TEMP\bridge-test"
node bridge\bridge.mjs
```

The phone asks for the bridge port when pairing (defaulting to 8788), remembers it per computer, and a QR code or discovery reply carries it too. For an emulator: `adb reverse tcp:8788 tcp:8789`, then pair with the address `127.0.0.1` and port 8789.

`node bridge\check.mjs` prints the setup check.

Set `BIONIC_PHONE_LM_PORT`, `BIONIC_PHONE_LMS` or `BIONIC_PHONE_LM_HOME` if LM Studio's server, CLI or folder is not where it usually is (see `bridge/paths.mjs`).

## Build the installer

It uses the C# compiler that is part of Windows, and the `node.exe` that is installed on your PC:

```powershell
powershell -ExecutionPolicy Bypass -File .uild.ps1
```

## Build the Android app

You need JDK 17 or newer and the Android SDK with `build-tools;36.1.0` and `platforms;android-36`. In Git Bash:

```bash
export JAVA_HOME="/c/path/to/your/jdk"
bash app/build.sh
```

The first build makes your own signing key in `app/signing`. Keep it, and never commit it. An app signed with your key can't be installed over the one from Releases. `DEBUG=1 bash app/build.sh` makes a version whose screens can be inspected with Chrome.
