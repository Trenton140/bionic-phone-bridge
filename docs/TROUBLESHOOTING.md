# Troubleshooting

**Start with Check my setup.** It is in the menu of the icon next to the clock, and in the app's settings. It checks Bionic, your models, the firewall, sleep and more, and fixes some things with one click.

## The app can't reach my PC

1. Is your PC on and awake? Tap **Wake it** in the app, or see [When your PC sleeps](SETUP.md#when-your-pc-sleeps).
2. Did someone sign in to Windows since it started? The bridge starts after that.
3. Is the icon next to the clock there? If not, open **Bionic Phone Bridge** from the Start menu.
4. Is the phone on the same network? Guest Wi-Fi often keeps devices apart. A VPN on the phone or PC can get in the way.
5. Run **Check my setup** on the PC and look at Windows Firewall and **Your network**. Windows often treats a home network as public, and then no phone can connect. **Make it private** changes that. By hand: Windows **Settings > Network & internet**, your network's properties, **Private network**.

## I can read chats but not send

Bionic is closed, or it was opened the normal way. The app shows a button that opens or restarts it. A restart stops a chat that is still working, so the app asks first.

## On mobile data or a weak connection

Just keep going. A message you send stays in its chat, and goes out when the connection is back. **Weak connection** under the title means that your PC hasn't answered for a while, and the app keeps trying. Chats you opened lately are kept on the phone, so you can read them without a connection.

## Messages in the app

| Message | What to do |
|---|---|
| "There's unsent text in this chat on your PC" | Tap **See and clear it**. The bridge never overwrites text that is in Bionic's box |
| "It wasn't confirmed, so it may have arrived" | Look in the chat first. **Try again** is safe: your PC takes the same message only once |
| "The app closed before the files arrived" | Tap **Edit** and add the files again |
| "Approvals from away are off" | The question still waits in Bionic. When you're home, turn on **Allow command approvals away from home**: right-click the bridge's icon, then **Settings**. See [Remote access](REMOTE.md) |
| "Bionic didn't take your answer" | Nothing was allowed or refused. Try again, or answer in Bionic on your PC |
| "Bionic still shows the question" | Give it a moment. If it stays, answer again or answer it in Bionic. An answer never counts for a newer question |
| "Waiting until you're home" | The chat may run commands without asking, and your PC doesn't start that from away. At home, tap **Send now**. To send it from away, tap **Change**, choose **Ask every time**, then **Try again**. See [Remote access](REMOTE.md) |
| "This chat uses a model on another computer" | Tap the model's name and choose one of this PC |
| "Free memory is ... and the model needs ..." | Close other programs on your PC, or use a smaller model |
| "This bridge can't read your version of Bionic" | A Bionic update changed something. Look for a newer bridge |
| "Bionic didn't accept the change" | Close dialogs in Bionic on your PC, then try again |
| "Speech recognition stopped" | Check that Google's Speech Services are installed and up to date |

## The app can't find my PC when pairing

Some networks block the search. Scan the QR code, or type the address that the pairing window shows.

## Notifications come late

While you're away from the app, it follows a chat that is working. Otherwise it looks about every 15 minutes, and Android may stretch that to save battery. In Android's settings, set the app's battery use to **Unrestricted**. Android 15 and newer let an app follow a chat for about 6 hours a day.

## The setup program didn't work

- **"Some files are in use":** quit the bridge in its menu, then try again.
- **"Another copy of the bridge is already running":** an older version is still open. Close its window, or restart your PC.

## Reporting a problem

Choose **Copy for a bug report** in Check my setup and paste it into a new issue. It has no names, addresses or chats in it. **Never share the bridge's data folder, a pairing code or a key.**
