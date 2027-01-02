# What changed

## 4.10.0

- **Search by meaning.** The search box can also find chats that say something in other words, in any language: "car trouble" finds the chat about squeaking brakes. It finds **pictures** by what is in them too: the ones you sent and the ones the model looked at. To turn it on, search for something and tap **Search by meaning** under the results. Your PC then downloads EmbeddingGemma 2 (316 MB) and reads your chats when it has nothing else to do. Everything stays on your PC, and the phone app doesn't grow
- **34 more voices on your PC**, American, British and a few characters, for who already has the natural voices. Tap the sound button, then **Get 34 more voices** (9 MB)
- **It waits while you think.** With Smart Turn v3, your phone hears from your voice whether you're done or only pausing, and then waits up to two and a half seconds. One tap gets it: the sound button in a conversation, then **Wait while I'm thinking** (about 16 MB). It works on your phone, and the app itself stays small
- After a pause, the speech recognition could forget the first part of your sentence. Every part is kept now
- With a fan or a car around you, it notices your pauses too
- When the speech recognition stops in the middle of a sentence, it is started again and your sentence stays whole

## 4.9.2

Small fixes after a third check, this time mostly of the app's screens and the PC program. The phone app has one change of its own, so update both.

**Safer**
- With approvals from away turned off, a phone away from home can no longer turn on a skill or remove an MCP connection. Turning things off still works.
- The text that **Copy this for a bug report** makes no longer has the name of your network or your Windows user name in it.
- The self-hosted relay no longer keeps a PC's secret in memory after checking it.

**Fixed**
- After five wrong tries, the pairing window shows a new code by itself. It used to keep showing the one that no longer worked.
- Loading a model that is already loaded does nothing. Before, it could be loaded a second time.
- If your phone's secure storage fails for a moment, the phone stays paired. It could lose the pairing before.
- A search could stay on "Searching" when an older one came in late.
- A graphics card that doesn't report its temperature or memory no longer shows "null".
- Very long conversations by voice no longer stop working.
- Chats that still wait for your PC are kept, also when there are more than 200 chats on the phone.
- "Send now" always stops the chat that the message belongs to.
- Times such as "1 min 60 s" are now written as "2 min 0 s".

## 4.9.1

Fixes from a second security check. All of it is on your PC. The app is the same as 4.9.0 apart from its number, so updating your phone can wait.

**Fixed**
- **Large files away from home no longer fill your PC's memory.** The PC read a file much faster than the phone could take it, and kept all of it in memory meanwhile. It now waits for the phone. The relay has less to hold too.
- Removing a phone closes its open connections at once. They had gone silent before, but stayed open.
- A request for a folder on another computer is refused before Windows looks for that computer.
- Bionic is found and opened when the name of its folder has a curly apostrophe.

## 4.9.0

This release brings together the work on security, steady connections and clearer screens. Please update both your PC and your phone. Versions 4.7 and earlier have security problems that are fixed since 4.8.

**New**
- **See how full a chat is.** The top of a chat shows how much of the model's context it uses, always in the same place. It turns orange from 80%. Tap it for the exact numbers.

**Fixed**
- The size of a model is right before it was loaded for the first time.
- The app tells its real version in the setup report.

**Easier to install**
- Windows treats most new home networks as public, and then phones can't connect at home. The installer now notices, asks whether it is your own network, and can make it private. **Check my setup** finds it too. Before, it said that everything was fine.

**Security**
- The bundled Node.js is 24.24.0, with the security fixes of three releases. The installer can't be built for others with an older one anymore.
- The relay moved to addresses that only your PC can claim. See below if you run your own.

**If you run your own relay**
- The default Cloudflare Worker name is now `bionic-phone-relay-v2`. `wrangler deploy` **replaces** a worker of the same name, so if your phone is already using a relay, deploy a new relay under a **new** name, point the PC at it, open the app once on home Wi-Fi so the phone learns the new address, and only then retire the old worker. Deploying over the name your phone relies on cuts it off until it is back on home Wi-Fi. See docs/REMOTE.md.
- Relay hardening: the relay frees a connection slot the moment a phone is removed or drops off (so one phone can't hold them all), and the self-hosted relay no longer keeps anything for a made-up mailbox.

## 4.8.1

A follow-up to the 4.8 security update. Please update both your PC bridge and your phone app so they are on the same build.

**Security**
- The firewall rule is now added through Windows' own network tool rather than by re-running the app with administrator rights, so a tampered copy of the app can't use this step to gain admin.
- Away access over a VPN is supported again: the rule keeps public Wi-Fi blocked while letting a phone reach the PC over a home VPN. If your phone still can't connect over the VPN, set the VPN network to Private in Windows.
- A phone's pairing token is never written to the phone in an unprotected form; if the phone's secure key store is unavailable, the computer stays listed and the phone re-pairs rather than storing the token in the clear.
- Files brought over when a chat is moved to another PC now land in a hidden folder inside the chat's working folder, and files that an editor or coding assistant would act on by itself are not placed at all.

**Changed**
- Version numbers are raised to 4.8.1 so this build is distinct from the earlier 4.8.

**New**
- **All, PC and Phone:** the chat list has three tabs, so you can see the chats you started on your PC and the ones you started on your phone apart. Chats that need you, or are working, are on top. Chats from before this version are under PC. To move one, hold it and choose **List under phone chats**.
- **Messages no longer get lost.** Until your PC has confirmed a message, it stays in its chat and on your phone, with its photos and files. That holds when you leave the chat, lose the connection, change from Wi-Fi to mobile data, or close the app. It goes out by itself, and never twice. If your PC's bridge stopped just as a message was going out, the app asks you to check the chat instead of sending it again.
- Photos and files that you added but didn't send yet are still there when you come back.
- If your voice recording can't be written down because the connection is gone, it is kept, with **Try again**.
- If your PC refuses a message, it is kept with the reason and what you can do about it, and isn't tried again by itself. One that was refused because you're away waits until you're home, and goes out with **Send now**.

**Questions from Bionic**
- Your answer goes to exactly the question that was on your phone. The bridge presses only the buttons of that question, and Submit only while your choice, and no other, is selected. When it can't be sure, it presses nothing and says so. It waits up to 12 seconds for Bionic to take an answer. "Answer sent" appears only when Bionic took it.
- An answer fits only the question that was on your phone. When the model asks the very same thing again, you answer again.
- If your phone may not answer right now, for example away from home, the question says so, and where to change it. If Bionic doesn't take an answer, it says whether anything was allowed.
- **Allow** and **Don't allow** look different, and long choices fit.

**More than one computer**
- A new chat that waits for a computer goes only to that one, unless you tap **Send to** another. What waited for more than a day asks before it goes out. Before a chat is copied, or one that waits for another computer is moved or deleted, the app asks you.
- Files keep their own place when a chat moves back and forth. A file that changed on both computers is kept twice, side by side. Settings files, files that may hold secrets, such as `.env`, and shortcuts and programs stay on their computer, and the chat says which.
- Removing a computer also deletes what this phone kept of it: copies of its chats, drafts, and messages that weren't sent yet.

**Better on a slow or broken connection**
- A chat that hangs no longer holds up the next one you open.
- When something can't be loaded, the app says why and offers **Try again**, instead of loading forever. After a few seconds it also says that the connection is slow.
- An answer stays on screen while the app reconnects. Before, it disappeared for a moment.
- Through a relay, the app notices a connection that went dead, for example in an elevator, and is back soon after you are. Large files also arrive over a slow line.
- A phone can move to a new relay while you're away. It keeps using the old one until your PC has answered over the new one, and **Paired phones** shows which phones still have to move. The PC leaves the old relay only after each phone has also been at home once, so a new relay that fails can't cut you off. If your PC goes back to 4.8, the app finds it again by itself.
- When the relay can't pass you on to your PC, the app says so and what to do, instead of asking you to pair again.
- Switches and settings show when they wait for your PC, and only move when your PC has confirmed it.
- Large web pages that the model made open quickly. One over 5 MB is shown as it is.
- The app no longer fetches its screens again at every start.

**Better to use**
- Larger text no longer runs off the screen, buttons are easier to hit, and a screen reader stays where you are.
- The settings are grouped by what is on your PC and what is on this phone. The menu of a chat starts with what you can do with that chat.
- If your PC no longer knows your phone, or the phone couldn't keep the pairing safely, the app says so and **Pair again** takes you straight to pairing.
- The app comes back to the chat you were in when Android closed it, or when the phone turned dark.

## 4.8

This is a security update. If you use Bionic Phone, please update both your PC bridge and your phone app. Versions 4.7 and earlier are affected. If you run your own relay (see docs/REMOTE.md), deploy the updated relay worker too.

**Security**
- Requests that arrive over the remote relay are now kept fully separate from requests made at your own PC, so a request from away can no longer be mistaken for one made at the computer.
- "Auto Review" and "Allow all" can no longer be turned on, and a chat already in one of those modes can no longer be messaged, from away unless you have turned on remote command approvals.
- Removing a phone now also clears its backup pairing code and any messages it had queued, and stops any live view it still held.
- Adding or turning on a model connection (MCP) from away now needs remote approval.
- A file is served to the phone only from inside that chat's own working folder.
- The relay no longer lets idle connections stop your phone from connecting, and it cleans up unused mailboxes.
- A single malformed message can no longer stop the bridge.
- The firewall rule is limited to private and home networks, never public Wi-Fi.

**Changed**
- No relay address is bundled anymore. To use Bionic away from home, deploy your own end-to-end encrypted relay (docs/REMOTE.md) and set it under Settings. A relay you have already configured keeps working after the update.

## 4.7

**New**
- A conversation keeps going when you put the app away (Android 13 and newer). A notification shows what is happening, with Mute and Hang Up buttons, and tapping it brings you back.

**Better**
- Muting no longer deletes what you just said. Everything you said before you tapped Mute still goes to the model, down to the last word.
- The size of a model isn't remembered wrongly anymore when another program loads it smaller for a moment.
- Changing the model or thinking level also works when Bionic's window is very narrow.

## 4.6

**Better**
- The keyboard no longer opens by itself during a conversation.
- Message boxes no longer get stray words such as "t1" after something was read aloud. Ones that were left there are removed.

## 4.5

**Better**
- Muting never stops the answer anymore. Before, it could fall silent when you muted just after the phone had heard something.
- With an older app and this version on your PC, the answer goes on after a second, from the sentence it was in.

## 4.4

**New**
- Natural voices that run on your own PC, for reading aloud and for conversations. No key, no Google, no limit, and no graphics memory. Get them in the app under **Settings > Voice** (English, 67 MB).

**Better**
- Long answers are read to the end, in parts, and start sooner.
- The list of voices shows where each one runs.

## 4.3

**New**
- Mute your microphone during a conversation. You can talk to someone else, and the answer goes on.
- The bridge can use another port than 8788. The QR code tells the phone, or type it after the address, as in `192.168.1.20:8789`.

**Better**
- Tapping the microphone in a chat stops reading aloud first, so voice typing doesn't write down what the phone says.
- The microphone always closes when you leave the conversation screen.
- The bridge also starts when a setting is damaged, and says what is wrong with a port that can't be used.
- A message about a chat can no longer replace the one about running work.

## 4.2

**New**
- The speed screen shows one model at a time. Pick a model to see its live speed and history, or compare them side by side.

**Better**
- The last speed on the first screen always belongs to the model that is loaded.
- Speeds are counted for the right model when LM Studio and Bionic run at the same time.
- Models whose file has a different name than the model itself are recognized too.

## 4.1

**New**
- In a conversation, the model can search the web, read a page it found, look up the weather and set a timer on your phone.
- Interrupt it by talking. A cough or an "mm-hm" doesn't stop it: it pauses, notices, and goes on.
- A moving picture that follows your voice and the model's.

**Better**
- The microphone stays open during a conversation, so nothing beeps between sentences (Android 13 and newer).
- More natural: a Gemini voice by default when you added a key, the best voice on your phone otherwise, longer stretches in one go, and a more relaxed way of talking.
- It waits longer when your sentence isn't finished, and what you add before it answers counts too.
- After an interruption, the model remembers only what you really heard.
- Updating no longer fails halfway when the program's folder is open somewhere.

## 4.0

**New**
- An installer for Windows, with a program next to the clock. Node.js, Git and PowerShell are no longer needed.
- Pairing with a QR code, and the app finds PCs on your network by itself.
- Hands-free conversations with your own model, answers read aloud, and natural voices with a Gemini key.
- Chats start on the phone when your PC is out of reach, and move into Bionic later. With a Gemini key on the phone, you get answers in the meantime.
- Skills and MCP connections in the app.
- Check my setup, on the PC and in the app.
- From the phone: open or restart Bionic, clear stuck text, wake the PC, keep it awake, and remove a paired phone.
- Every language of Bionic, chats with cloud models, and AMD and Intel graphics cards.

**Better**
- New models show up by themselves.
- Notifications also arrive with the screen off, and for questions that come up later.
- A message that fails no longer leaves text behind in Bionic.
- Settings and pairings are kept outside the program, so an update can't delete them.
- Projects in the top folder of a drive, two downloads of one model, and a moved LM Studio folder now work.

**Changed**
- The Android app has a new ID, `app.bionicphone`. It installs next to version 3 and has to be paired once.

## 3.2

First public version.
