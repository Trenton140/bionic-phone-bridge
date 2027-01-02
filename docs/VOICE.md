# Voice

## Talk with your model

In a chat, tap the button with the sound waves. Then just talk. The microphone stays open, so you can also talk while it is speaking: it stops and listens. Tap the picture in the middle to interrupt or to pause. **Mute** turns your microphone off, so you can talk to someone else while the answer goes on. After two minutes without a word, it pauses by itself.

### Wait while I'm thinking

Without it, the phone goes by the length of your silence and your last word: 0.7 seconds, or 1.5 after a word like "and". With it, the phone also hears from how you say something whether you're done. If you sound like you're in the middle of something, it waits up to two and a half seconds. If you're done, the answer usually starts a tenth of a second later than without it, and sometimes, when it guesses wrong, more than a second.

To get it, tap the sound button in a conversation, then **Wait while I'm thinking**. It is about 16 MB, and the same menu turns it off or removes it. It needs Android 13. A small model on your phone does this, [Smart Turn v3](https://huggingface.co/pipecat-ai/smart-turn-v3), made for 23 languages. The sound doesn't leave your phone for it. It can be wrong: then just go on talking.

On Android 12 and older, the phone listens sentence by sentence instead. There it beeps each time, and you interrupt with a tap.

## Keep talking when you put the app away

On Android 13 and newer, press Home or switch to another app and the conversation keeps going: a notification stays up showing what is happening, with **Mute** (or **Unmute**) and **Hang Up** buttons. Tap the notification to go back to the conversation. Without the right to show notifications it also keeps going, but you only see the buttons in the app. A paused conversation lets the phone sleep. On Android 12 and older it stops when you leave the app instead.

### What it can do

- Search the web, and read a page it found
- Look up the weather
- Set a timer on your phone

The search goes through [Exa](https://exa.ai), which is free without an account up to a limit. When you reach it, the model looks in Wikipedia or says so. To raise the limit, make a key at Exa and save it as `web-search-key.txt` in `%LOCALAPPDATA%\Bionic Phone Bridge\data`.

These conversations go straight to the model that is loaded on your PC, without Bionic in between. That makes them quick, but the model can't open your files or run commands in them. Afterwards the conversation is saved as a chat. Write something in it, and it continues in Bionic with everything you said.

Your phone turns your speech into text with its own speech recognition, usually Google's.

### Which model

A model that can answer without thinking first is best. Measured on an RTX 3090:

| Model | Starts to answer after |
|---|---|
| Qwen4 35B A3B, thinking off | about 0.2 seconds |
| Muse Glimmer 1.5, thinking low | about 1.2 seconds |

Models with "A3B", "A4B" or similar in their name answer quickly for their size. On a smaller graphics card, try a small model such as Gemma 4 E4B.

## Have answers read aloud

Tap the speaker under an answer. Under **Settings > Voice** you can have new answers read by themselves, and choose a voice:

- **This phone's voice** works everywhere, also without internet, and stays on your phone.
- **Voices on your PC** sound natural and stay between your phone and your PC. The first time, tap **Get natural voices**: your PC downloads 67 MB from Hugging Face, and eight voices appear. They need no key and no graphics memory, only one core of your processor and about 300 MB of memory while they speak. They speak English; your phone's voice reads other languages, and takes over when your PC can't be reached. On an i7-11700K, speech starts after about 0.1 seconds and is made 3.7 times faster than you hear it. The model is [Phonon 31M](https://huggingface.co/gradium/phonon-31m-en) by Gradium (Apache 2.0).
- **Gemini voices** also sound natural, and are used by default once you added a key. They need your own key from [Google AI Studio](https://aistudio.google.com/apikey), and the text goes to Google. When Google doesn't answer, the phone's voice reads instead. A free key allowed only 3 voice requests a minute in December 2026, and one answer can use two, so in a quick conversation you will hear both voices. A key with billing turned on allows more.

## Your own Gemini key

It is optional, and there are two places for it:

- **On your PC** (menu next to the clock > Settings > Add a Gemini key): Gemini's voices, and better voice typing.
- **On your phone** (app > Settings > Voice): answers and natural voices while your PC can't be reached.

Google may use what you send with a free key to improve its products. Its limits and prices can change.
