# Setup guide

## What you need

- A PC with 64-bit Windows 10 or 11, and [Bionic](https://lmstudio.ai). Open Bionic once.
- A model. Either one on your PC (download it in Bionic or LM Studio), or a cloud model in Bionic.
- A phone with Android 10 or newer.

## Install the bridge on your PC

Open **BionicPhoneSetup.exe** from the [latest release](https://github.com/Trenton140/bionic-phone-bridge/releases/latest). It needs no other programs. The choices:

- **Start with Windows:** the bridge and Bionic open after you sign in.
- **Let phones on my network connect:** adds one rule to Windows Firewall, for this program and your own network only. Windows asks for permission. If Windows treats your network as public, as it does with most new ones, the installer asks whether it is yours. Say yes only at home or on a network you trust.
- **Let my phone answer Bionic's questions:** see [Security](SECURITY.md) first.

The bridge lives next to the clock. Click its icon for the menu. Windows may hide it behind the small arrow.

### Windows says it protected your PC

Windows warns about programs that few people have downloaded and that have no paid certificate. This is one of them. The source code is all here, and you can [build the installer yourself](DEVELOPMENT.md). Each release lists the file's SHA-256, so you can check that your download is the same:

```powershell
Get-FileHash .\BionicPhoneSetup.exe
```

## Pair your phone

1. Install the **.apk** from the same page. Android asks you to allow installs from your browser, and Play Protect may ask once more, because the app isn't from the Play Store.
2. On your PC, click the icon next to the clock and choose **Pair a phone**.
3. In the app, choose **Scan the QR code**.

Without a camera: the app lists the computers it finds on your network. Tap yours and type the code. A code works once, for 10 minutes.

To add another PC, install the bridge there too. In the app, tap the computer's name at the top, then **Add a computer**.

## Use it away from home

Either deploy your own **[end-to-end encrypted blind relay](REMOTE.md)** (no VPN, no port forwarding, works over mobile data and behind CGNAT), or use a VPN into your home network such as WireGuard, Tailscale, or your router's own. Nothing is bundled with the app. **Don't forward the port on your router.**

1. On your PC, open the menu next to the clock and turn on **Settings > Allow phones that come in through a VPN**.
2. Connect the VPN on your phone. The app finds your PC at any address it has.

While you're home, make a **backup pairing code** in the app's settings. It lets you pair again when nobody is at your PC.

## When your PC sleeps

A sleeping PC can't be reached. By default the bridge keeps it awake while the model works or a phone is connected. Under **Settings > Keep this PC awake** you can choose **Always**.

The app can also wake it: when your PC can't be reached, tap **Wake it**. For that:

1. The PC must be connected with a **network cable**.
2. In the BIOS, turn on **Wake on LAN**. It can also be called "Power On By PCI-E". Turn off "ErP" if there is such a setting.
3. In Windows' Device Manager, open your network card, then **Power Management**, and allow it to wake the computer.
4. To wake it after a shutdown as well, turn off **Fast Startup** in Windows' power options.

Away from home this often doesn't work, because most VPNs don't pass the signal on. After a shutdown, someone also has to sign in to Windows before Bionic opens. Sleep is the better choice.

## Update

Open the new BionicPhoneSetup.exe and choose **Update**, and install the new .apk over the old one. Your pairings and settings stay.

**From version 3:** version 4 is a new app with its own icon, so install it next to the old one and pair again. Then remove the old app. On the PC, close the old bridge window, and run `Set-Startup.ps1 -Undo` in its folder if you used that.

## Remove it

Windows Settings > Apps > **Bionic Phone Bridge** > Uninstall. Your Bionic chats are never touched.
