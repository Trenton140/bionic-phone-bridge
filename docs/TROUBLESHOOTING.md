# Troubleshooting

## The app can't connect

1. Is the bridge's window open, and does it say "Bionic Phone bridge is running"? If not, start `Start-Bridge.cmd`.
2. Does the window's title start with **Select**? Windows pauses a program while text is selected in its window. Press **Esc** there.
3. Is the phone on the same network as the PC? Guest Wi-Fi often blocks this.
4. Did the PC's address change? Compare it with the one in the bridge's window, and repair the computer in the app. A fixed address in your router's settings prevents this.
5. Did you run `Allow-Phone.ps1`? Run it again if Node.js was installed again in another folder.
6. Is a VPN running on the PC or the phone? Try without it.

## I can read chats but not send

Bionic wasn't opened with the **Bionic for phone** shortcut. Close it completely, also in the tray next to the clock, and open it with the shortcut.

## Notifications stop after a long time

Android 15 and newer let an app check in the background for about 6 hours a day. Open the app once to start checking again.

## Messages in the app

| Message | What to do |
|---|---|
| "There's unsent text in this chat on your PC" | Send or clear the text in Bionic's message box. The bridge never overwrites it |
| "This chat uses a model on another computer" | Tap the model's name in the app and choose one |
| "Bionic didn't offer that model" | The `label` in `machine.json` must match the name in Bionic's model menu. See [Models and settings](MODELS.md) |
| "This model doesn't have that thinking level" | Choose another level. Levels differ per model |
| "Free RAM is ... and the model needs ..." | Close other apps, or use a smaller model |
| "The model didn't load" | Load it once in LM Studio to see the reason |

## The bridge doesn't start

- **"No models are set up yet":** run `Setup.ps1`.
- **"Port 8788 is in use":** the bridge is already running. `Restart-Bridge.ps1` closes it and opens it again.
- **An error about `node:sqlite`:** Node.js is older than 22.13.
- **An error about `openssl`:** install Git for Windows.

## It stopped working after a Bionic update

The bridge depends on how Bionic looks and stores its chats, and an update can change that. Check for a newer version here, or open an issue with your Bionic version and the message you see.

Before you post, remove anything private. **Never share the `bridge\data` folder or a pairing code.**
