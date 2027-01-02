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
| `bridge/local-voice.mjs`, `voice-worker.mjs`, `phonon/` | The voices that run on the PC |
| `bridge/carryon.mjs` | Sends "carry on" once when a chat was cut off because it was full. Off, unless `settings.json` in the data folder has `"carryOn": true` |
| `bridge/cert.mjs`, `qr.mjs`, `paths.mjs` | The certificate, QR codes, where files are |
| `bridge/ui` | The app's screens. `net.js`: asking the PC, also over a bad connection. `more.js`: chats on the phone. `talk.js`: voice |
| `bridge/flow.test.mjs` | The screens against a pretend computer that is slow, silent or gone |
| `tray` | The program next to the clock (`Tray.cs` and others) and the installer (`Setup.cs`) |
| `app` | The Android app |

## What the screens promise

Keep these when you change something:

- A message is stored on the phone before it is sent, and only removed when the PC confirmed it. Each one has a key, and the PC takes a key once, so it is always safe to send it again. The key is written down before the message goes out. After a stop halfway the PC answers "unsure", and only the person decides.
- When the PC refuses a message, it is kept with the reason and what to do. It is never tried again by itself.
- An answer to a question fits one appearance of that question. `readAsk` marks each one, and the mark is part of the key. The mark also changes when something is added to the chat. Every press goes to a button inside that question, never to one beside it, in another question, or in the message box, and no key is ever pressed. Submit is pressed only when the chosen answer, and no other, is selected. When any of this can't be shown, nothing is pressed.
- What waits for a computer goes to that computer only, and asks first after a day. The page of another computer can't change it: `askChat` in the app asks before it is moved or deleted.
- Nothing looks done before the PC said so: messages, answers to questions, and switches.
- A request counts as lost when it is silent for too long, not when it takes long. `patience()` in `net.js` sets how long, from how fast the line has been.
- Loading signs come after 0.4 seconds and are never there for a minimum time, so a fast connection doesn't flicker or wait.
- Everything that can fail has a way to try again.
- The phone takes a relay address and mailbox only from the PC's own answer inside the encrypted connection, and goes over to them once a whole answer came that way (`Pcs.relays`, `Relay.look`). The PC closes the old relay only when each phone gave back a word from such an answer and was then reached directly once (`relaymove.mjs`).
- The PC's screens also run in the Android app of 4.8. What that app doesn't have (`keepFile`, `keptFile`, `keepOnly`, `askChat`, `pairAgain`) is always asked for first.
- Through the relay, a request that may have arrived is only repeated when that does no harm (`Relay.repeats`).

## Run it from the source

With Node.js 22.13 or newer, open `Start-Bridge.cmd`. It shows the QR code in its window. Settings go to `%LOCALAPPDATA%\Bionic Phone Bridge\data`.

To try changes next to the installed version, use another port and folder. Without `--lan`, only this PC can connect:

```powershell
$env:BIONIC_PHONE_PORT = '8789'; $env:BIONIC_PHONE_DATA = "$env:TEMP\bridge-test"
node bridge\bridge.mjs
```

The app uses port 8788, unless the QR code or the computer's answer on the network names another. You can also type it, as in `192.168.1.20:8789`. For an emulator: `adb reverse tcp:8789 tcp:8789`, then pair with the address `127.0.0.1:8789`.

`node bridge\check.mjs` prints the setup check. `node --test bridge\*.test.mjs` tests the QR code.

## Build the installer

It uses the C# compiler that is part of Windows, and the `node.exe` that is installed on your PC:

```powershell
powershell -ExecutionPolicy Bypass -File .\build.ps1
```

## Build the Android app

You need JDK 17 or newer and the Android SDK with `build-tools;36.1.0` and `platforms;android-36`. In Git Bash:

```bash
export JAVA_HOME="/c/path/to/your/jdk"
bash app/build.sh
```

The first build makes your own signing key in `app/signing`. Keep it, and never commit it. An app signed with your key can't be installed over the one from Releases. `DEBUG=1 bash app/build.sh` makes a version whose screens can be inspected with Chrome.

## Search by meaning

`bridge/meaning.mjs` downloads the model, decides when to read chats and asks the questions. `meaning-worker.mjs` is a process of its own that runs the model with ONNX Runtime, so a fault there can't stop the bridge. `words.mjs` is the tokenizer. Before you start the bridge from this folder, run `node scripts/get-ort.mjs` once. `build.ps1` does it by itself.

- The index, `data/meaning/index.sqlite`, has only numbers and where they belong, and a small copy of each picture for the results. The text stays in Bionic's own files.
- `Pictures.cs` opens pictures with what Windows brings, one at a time in a program of its own, turns them the right way up and scales them. The model gets at most 630 pieces: with 2,520, 40 known photos were found no better and it took five times as long (1 and 5 seconds a picture).
- Pictures have their own group in the results, because text about the same thing usually scores higher.
- It reads only while no chat is being answered and a laptop is plugged in, with two threads at a low priority, and stops its process after a minute without work.
- Short, vague messages look a little like everything. So the average similarity to 24 unrelated topics is taken off every score. With that, searches about something in 88 real chats had a best score of 0.137 or more, and unrelated ones mostly less than 0.10. `LEAST` is 0.105.
- `BIONIC_TEST_MEANING=<folder with the five model files> node --test bridge/meaning.test.mjs` also tests with the real model.

## Smart Turn

`TurnFiles.java` gets the model and ONNX Runtime on the phone, after one tap. `app/build.sh` only needs the Java half. `TurnModel.java` is loaded by a class loader of its own, because Android looks for libraries only inside the app. `Turn.java` decides when it runs, `Mel.java` prepares the sound, `Pause.java` has the rules for how long to wait, and `app/test/PauseTest.java` tests the last two at every build. `app/test/MelDump.java` writes what `Mel.java` makes, to compare it with `WhisperFeatureExtractor(chunk_length=8)`: they should differ by less than 0.0001.

Measured with 1,280 recordings of real people from four sources: 751 pauses in the middle of speech, and 712 moments where someone was done or had a finished sentence.

| | Without | With, 0.4 and 3 s | With, 0.8 and 2.5 s |
|---|---|---|---|
| Cut off at any pause of 0.4 s or more | 15% | 36% | 7% |
| Cut off in the middle of a thought, pause of 1.5 s | 60% | 12% | 12% |
| Average wait when done | 0.73 s | 0.87 s | 1.08 s |

Simply waiting 0.1 s longer without a model gives 9%, 60% and 0.83 s. So the model is worth it for pauses in the middle of a thought, not for the rest.


## Voices that were tried and left out

Pocket TTS (German, Spanish, Italian, Portuguese, French) as ONNX: with the voices that fit that export, short sentences often lost their first word or came out wrong (14% of the words with the best voice, by speech recognition), and French was slower than real time. The phone's own voice reads those languages better. Newer versions of the model exist without an ONNX export.
