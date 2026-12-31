# Security and privacy

A paired phone can read your Bionic chats and send messages to a model that may run commands on your PC. Treat it like a key to your computer, and keep a screen lock on it.

## How it is protected

- **Encrypted:** the bridge makes its own certificate. The app remembers it when you pair and refuses any other.
- **Pairing** needs a code that works once, for 10 minutes and 5 tries. Both sides prove that they know it, so nobody in between can pose as your PC.
- **Each phone has its own key.** The PC keeps only a hash of it. You can remove a phone in the menu next to the clock, or in the app under Paired phones.
- **Firewall:** the installer's rule lets in only this program, and only your own network. The VPN setting widens that to private addresses.
- **Websites can't use it:** the bridge refuses commands that don't come from the app.

## What to think about

- **Answering questions from the phone** is off unless you turn it on. With it on, anyone who holds your unlocked phone can allow commands on your PC. The same switch controls whether the app can set a chat to "Allow all".
- **Backup pairing code:** it stays valid until it is used. Keep it in a password manager.
- **Phone mode:** the bridge opens Bionic with a control port that only programs on your own PC can use. Any program running there could control Bionic through it. If you share the PC or don't trust what runs on it, don't use this.
- **MCP connections** see what the model sends them. Only add ones you trust. The app can add web addresses only, never programs.
- **Finding PCs:** the bridge tells devices on your network its name and a number that identifies it, when the app asks. Nothing else.
- **Don't open the port** (8788) on your router. Use a VPN.

## What leaves your PC and phone

| What | Where it goes | When |
|---|---|---|
| Chats and files | Your paired phones, and another of your PCs when you move a chat | Over your own network or VPN, or an end-to-end encrypted relay you set up for use away from home |
| Your voice | Your phone's speech recognition, usually Google's | When you talk or dictate |
| Voice recordings | Google Gemini | Only with a Gemini key on your PC |
| Text that is read aloud | Google Gemini | Only with a Gemini key and a Gemini voice |
| A request for the voice files, nothing you wrote | Hugging Face | Once, when you tap **Get natural voices** |
| What the model searches for, and pages it reads, in conversations | Exa, or Wikipedia | When it searches the web |
| The place you ask about | Open-Meteo | When you ask for the weather |
| Messages while your PC is away | Google Gemini | Only with a Gemini key on your phone |

There are no analytics, and nothing checks for updates. Gemini keys are encrypted on the device where you enter them. Bionic itself can use cloud models; this project doesn't change what Bionic sends.

## Lost your phone?

On your PC, open the menu next to the clock and choose **Paired phones > Remove**.

## Report a security problem

Please use **Security > Report a vulnerability** on GitHub instead of a public issue.
