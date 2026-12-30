# Settings

Most settings are in two places: the menu of the icon next to the clock on your PC, and the button with the sliders in the app.

## On your PC

| Setting | What it does |
|---|---|
| Start with Windows | Opens the bridge after you sign in |
| Open Bionic when the bridge starts | Opens Bionic in the way your phone needs ("phone mode") |
| Phones may answer Bionic's questions | A paired phone can allow or refuse commands. Off unless you turn it on |
| Keep this PC awake | While the model works or a phone is connected, always, or never |
| Allow phones that come in through a VPN | Widens the firewall rule from your own network to private VPN addresses |
| Name of this PC | The name in the app |
| Add a Gemini key | Turns on Google's voice typing and natural voices |

## Models

The bridge finds your models by itself. Loading uses the settings that you saved for a model in LM Studio, such as its context length. Only one model is loaded at a time. A model that doesn't fit in your memory isn't loaded, because that can freeze a PC.

A model that the app loaded is unloaded after 30 minutes without use. You can turn that off in the app. Models that you load yourself in LM Studio or Bionic are left alone.

### Your own names and limits

For more control, make or edit `machine.json` in `%LOCALAPPDATA%\Bionic Phone Bridge\data`, then choose **Restart the bridge** in the menu. Everything is optional:

```json
{
  "models": {
    "publisher/model-name": {
      "name": "My model",
      "about": "Good for code",
      "start": "medium",
      "context": 65536,
      "need": [10, 28, 21.5]
    }
  }
}
```

| Setting | What it does |
|---|---|
| the part before `{` | The model's key. `lms ls` in a terminal lists the keys |
| `name`, `about` | What the app shows |
| `start` | Thinking level for new chats: `off`, `low`, `medium`, `high` or `xhigh` |
| `context` | Loading is undone unless LM Studio used exactly this context length |
| `need` | Free memory required, in GB: RAM, virtual memory, graphics memory |
| `launcher` | A PowerShell script of your own that loads this model |
| `photos` | `false` hides the photo choices |

`gpuWatts` next to `models` sets your graphics card's power limit, if NVIDIA's driver doesn't report one. In `settings.json`, `"idleAll": true` also unloads idle models that you loaded yourself.
