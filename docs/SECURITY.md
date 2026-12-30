# Security and privacy

A paired phone can read your Bionic chats and send messages to a model that may run commands on your PC. Treat a paired phone like a key to your computer, and keep a screen lock on it.

## How it is protected

- **Encrypted connection:** the bridge makes its own certificate on your PC. The app remembers it when you pair and refuses any other.
- **Pairing codes** work once and end after 10 minutes, or after 5 wrong tries.
- **Phone keys:** each phone gets its own key. The PC keeps only a hash of it.
- **Firewall:** `Allow-Phone.ps1` lets in devices on your own network only.

## What to think about

- **Answering questions from the phone** (`answers`) is off unless you turn it on. With it on, anyone holding your unlocked phone can allow commands on your PC.
- **Command approvals:** the app can change Bionic's command approval setting for a chat. With "Allow all", every command in that chat runs without asking. This works even when `answers` is off.
- **Backup pairing code:** it works once and has no end date. Keep it in a password manager.
- **Bionic's control port:** the "Bionic for phone" shortcut opens a port that only programs on the same PC can use. Any program running there could control Bionic through it. If you share the PC or don't trust what runs on it, don't use the shortcut.
- **Don't forward port 8788** on your router. Use a VPN.

## What leaves your PC

- Your chats go only to your paired phones, and to another of your computers when you move a chat there.
- Voice recordings go to Google only if you add a Gemini key. The key is encrypted for your Windows account.
- Android's own voice input follows the settings of your phone's keyboard or voice app.
- The bridge has no analytics and doesn't check for updates.

Bionic itself can use cloud models. This project doesn't change what Bionic sends.

## Lost your phone?

Close the bridge's window. In PowerShell, open the `bridge` folder and run:

```powershell
node bridge.mjs --unpair
```

This removes every paired phone and the backup code. Then start the bridge and pair again.

## Report a problem

For a security problem, please use **Security > Report a vulnerability** on GitHub instead of a public issue.
