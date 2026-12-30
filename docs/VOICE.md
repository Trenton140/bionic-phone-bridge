# Voice

## Talk with your model

In a chat, tap the button with the sound waves. The app listens, answers out loud, and listens again. Tap the circle to interrupt or to answer right away. When nobody says anything for a while, it pauses.

These conversations go straight to the model that is loaded on your PC, without Bionic's tools in between. That makes them quick, but the model can't open files or run commands in them. Afterwards the conversation is saved as a chat. Write something in it, and it continues in Bionic with everything you said.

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
- **Gemini voices** sound more natural. They need your own key from [Google AI Studio](https://aistudio.google.com/apikey), and the text goes to Google. When Google doesn't answer, the phone's voice reads instead.

## Your own Gemini key

It is optional, and there are two places for it:

- **On your PC** (menu next to the clock > Settings > Add a Gemini key): natural voices, and better voice typing.
- **On your phone** (app > Settings > Voice): answers and natural voices while your PC can't be reached.

Google may use what you send with a free key to improve its products. Its limits and prices can change.
