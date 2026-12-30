# Bionic Phone Bridge

Use [LM Studio Bionic](https://lmstudio.ai/docs/bionic) on your Windows PC from your Android phone. Read your chats, send messages, watch answers arrive, and answer Bionic's questions while you're away from your desk.

Your models, chats and files stay on your PC. The phone talks straight to a small program there, called the bridge. There is no account and no cloud server in between.

> This is an unofficial hobby project. It isn't made or supported by LM Studio. It works by reading Bionic's own files and clicking in Bionic's window, so **a Bionic update can break it**. It was last tested with Bionic 1.2.9 on Windows 11.

<img src="docs/model-picker.jpg" alt="The app on a phone, choosing a model for a new chat" width="260">

## What it does

- **Chats:** read, search, start, continue, stop, edit and go back in your Bionic chats
- **Live answers:** see text, thinking steps and tool use as they happen
- **Questions:** allow or refuse commands from the phone, if you turn that on
- **Files:** send photos and files, open the files a chat made, and see what changed
- **Models:** load, unload and switch models, and choose the thinking level
- **PC status:** GPU, memory, temperatures, fans, battery and writing speed
- **Notifications** when an answer is ready or needs you
- **Several PCs** in one app, and moving a chat from one to another
- **Voice typing** with Android's own voice input, or with Google Gemini if you add your own key

## What you need

| | |
|---|---|
| PC | Windows 11 with LM Studio, Bionic and at least one downloaded model |
| [Node.js](https://nodejs.org) | version 22.13 or newer |
| [Git for Windows](https://git-scm.com/download/win) | provides OpenSSL, which makes the bridge's certificate |
| Phone | Android 10 or newer |

An NVIDIA graphics card is optional. Without one, the app leaves out the GPU numbers.

## Quick start

1. **Download the bridge:** choose **Code > Download ZIP** on this page and unpack it, or run `git clone https://github.com/Trenton140/bionic-phone-bridge`.
2. **Set it up:** open PowerShell in that folder and run:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\Setup.ps1
   ```
3. **Let your phone in:** run this and accept the admin prompt:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\Allow-Phone.ps1
   ```
4. **Open Bionic** with the new desktop shortcut **Bionic for phone**. Close Bionic first if it's already open.
5. **Start the bridge:** double-click `Start-Bridge.cmd`. It shows an address and a pairing code.
6. **Install the app:** on your phone, download the APK from [Releases](https://github.com/Trenton140/bionic-phone-bridge/releases/latest) and open it. Android asks you to allow installs from your browser.
7. **Pair:** enter the address and code in the app, with the phone on the same network as the PC.

The [full setup guide](docs/SETUP.md) explains each step, starting with Windows, and using it away from home.

## Guides

- [Setup guide](docs/SETUP.md)
- [Models and settings](docs/MODELS.md)
- [Troubleshooting](docs/TROUBLESHOOTING.md)
- [Security and privacy](docs/SECURITY.md): please read this before you let the phone answer Bionic's questions
- [How it works, and building the app yourself](docs/DEVELOPMENT.md)

## License

[MIT](LICENSE). Bionic and LM Studio belong to their owners.
