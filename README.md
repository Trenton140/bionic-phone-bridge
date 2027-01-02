# Bionic Phone

A chat app for your Android phone that uses the AI on your own Windows PC, through [LM Studio Bionic](https://lmstudio.ai/docs/bionic). Read and continue your Bionic chats, talk with your model out loud, and keep going when your PC is out of reach.

Your models, chats and files stay on your PC. The phone talks straight to a small program there, called the bridge. There is no account and no server in between. For use away from home without a VPN you can add [your own encrypted relay](docs/REMOTE.md).

> This is an unofficial hobby project. It isn't made or supported by LM Studio. It works by reading Bionic's own files and clicking in Bionic's window, so **a Bionic update can break it**. Tested with Bionic 1.2.9 on Windows 11.

<img src="docs/model-picker.jpg" alt="The app on a phone, choosing a model for a new chat" width="240"> <img src="docs/conversation.jpg" alt="A spoken conversation" width="240"> <img src="docs/skills.jpg" alt="Switching skills on and off" width="240">

## Install it

**On your PC** (Windows 10 or 11, 64-bit, with [Bionic](https://lmstudio.ai) installed)

1. Download **BionicPhoneSetup.exe** from the [latest release](https://github.com/Trenton140/bionic-phone-bridge/releases/latest) and open it. Windows may say that it doesn't know the program: choose **More info**, then **Run anyway**. [Why?](docs/SETUP.md#windows-says-it-protected-your-pc)
2. Choose **Install**, and allow the one question from Windows. It lets phones on your own network connect. If it asks whether this is your own network, say yes at home.
3. A window with a QR code opens.

**On your phone** (Android 10 or newer)

1. Download the **.apk** file from the [same page](https://github.com/Trenton140/bionic-phone-bridge/releases/latest), open it, and allow the install.
2. Open the app, choose **Scan the QR code**, and point the camera at your PC.

That's all. The [setup guide](docs/SETUP.md) has more help.

## What it does

- **Chats:** read, search, start, continue, stop, edit and go back in your Bionic chats, and watch answers arrive
- **Search by meaning:** find a chat that says it in other words, or a picture by what is in it. This happens on your own PC, and only after you turn it on
- **Talk instead of typing:** a hands-free conversation with your own model. Interrupt it by speaking, and let it search the web. Answers can also be read aloud, by natural voices that run on your own PC
- **Works when your PC doesn't:** chats start on the phone and move into Bionic when your PC is back. With your own Gemini key, you also get answers in the meantime
- **Questions:** allow or refuse commands from the phone, if you turn that on
- **Skills and MCP connections:** switch them on and off, and add connections
- **Files:** send photos and files, open what a chat made, and see what changed
- **Models:** load, unload and switch models, and choose the thinking level. Cloud models work too
- **Repairs from afar:** restart Bionic, clear stuck text, wake your PC, and check the setup
- **Several PCs** in one app, and moving a chat from one to another
- **Every language of Bionic**

## Guides

- [Setup](docs/SETUP.md): pairing, use away from home, waking your PC, updating, removing
- [Remote access without a VPN](docs/REMOTE.md): end-to-end encrypted blind relay for mobile data and any Wi-Fi
- [Voice](docs/VOICE.md): conversations, voices, and which model answers fastest
- [Troubleshooting](docs/TROUBLESHOOTING.md): start with **Check my setup** in the menu next to the clock
- [Settings](docs/SETTINGS.md)
- [Security and privacy](docs/SECURITY.md): please read this before you let the phone answer Bionic's questions
- [How it works, and building it yourself](docs/DEVELOPMENT.md)
- [What changed](CHANGELOG.md)

## License

[MIT](LICENSE). Bionic and LM Studio belong to their owners. The installer includes [Node.js](https://nodejs.org), under its own license.
