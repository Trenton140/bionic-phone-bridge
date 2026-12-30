# Setup guide

## 1. Install what it needs

1. [LM Studio](https://lmstudio.ai) and Bionic. Open both once.
2. At least one model, downloaded in LM Studio. Load it there once and choose settings that run well, such as the context length. The bridge uses the settings you save in LM Studio.
3. [Node.js](https://nodejs.org) 22.13 or newer.
4. [Git for Windows](https://git-scm.com/download/win).

## 2. Run Setup

Put the bridge's folder somewhere permanent, open PowerShell in it, and run:

```powershell
powershell -ExecutionPolicy Bypass -File .\Setup.ps1
```

Setup:

- checks that everything is installed
- finds your models and writes them to `bridge\data\machine.json`
- asks whether a paired phone may answer Bionic's questions, such as allowing a command ([what that means](SECURITY.md))
- builds a small program that reads temperatures, fans and battery
- adds the desktop shortcut **Bionic for phone**

Run it again after you add or remove a model. Your own changes are kept.

## 3. Let your phone through the Windows firewall

```powershell
powershell -ExecutionPolicy Bypass -File .\Allow-Phone.ps1
```

This opens port 8788 for devices on your own network only. To undo it, add `-Undo`.

## 4. Open Bionic with the shortcut

Close Bionic completely, then open it with **Bionic for phone**. The shortcut starts Bionic with a control port that only programs on this PC can reach. The bridge needs it to send messages.

If you open Bionic the normal way, the app can still show your chats, but it can't send anything.

## 5. Start the bridge

Double-click `Start-Bridge.cmd` and leave its window open. You can minimize it. It shows this PC's address and a pairing code that works once, for 10 minutes. For a new code, click the window and press **Enter**.

## 6. Install and pair the app

1. On your phone, open the [latest release](https://github.com/Trenton140/bionic-phone-bridge/releases/latest) and download the `.apk` file.
2. Open it and allow the install.
3. Connect the phone to the same network as the PC.
4. Enter the address and the pairing code.

To add another PC, set up the bridge there too, then add that computer in the app.

## Start with Windows (optional)

```powershell
powershell -ExecutionPolicy Bypass -File .\Set-Startup.ps1
```

Bionic and the bridge then open after you sign in to Windows. It can take a few minutes if you have many startup apps. To undo it, add `-Undo`. No model is loaded at startup; load it from the app when you need it.

## Use it away from home (optional)

Use a VPN into your home network, such as WireGuard, Tailscale or your router's own VPN. **Don't forward port 8788 on your router.**

Some VPNs give your phone an address outside your home network. If the app connects at home but not through the VPN, allow the VPN's address range as well:

```powershell
powershell -ExecutionPolicy Bypass -File .\Allow-Phone.ps1 -From LocalSubnet,100.64.0.0/10
```

That example is Tailscale's range. Replace it with your VPN's.

While you're still at home, open the app's settings and make a **backup pairing code**. It lets you pair a phone again when you can't see the bridge's window.

## Gemini voice typing (optional)

The microphone uses Android's voice input. To use Google's Gemini instead, get a key at <https://aistudio.google.com/apikey> and run:

```powershell
powershell -ExecutionPolicy Bypass -File .\Set-Gemini-Key.ps1
```

Your recordings then go to Google. To go back, add `-Remove`.

## Update

1. Close the bridge's window.
2. Replace the files with the new version, but **keep the `bridge\data` folder**. It holds your pairings and settings.
3. Run `Setup.ps1`, then `Start-Bridge.cmd`.
4. If the release has a new APK, install it over the old one.

## Remove it

Run `Set-Startup.ps1 -Undo` and `Allow-Phone.ps1 -Undo`, then delete the folder, the desktop shortcut and the app.
