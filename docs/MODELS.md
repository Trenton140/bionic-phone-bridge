# Models and settings

`Setup.ps1` writes `bridge\data\machine.json`. You can edit it in Notepad. Restart the bridge afterwards with `Restart-Bridge.ps1`.

```json
{
  "name": "My PC",
  "answers": false,
  "models": {
    "publisher/model-name": {
      "name": "My model",
      "label": "Model Name 9B",
      "about": "9B, Q4_K_M, 5.5 GB",
      "sizeGB": 5.5,
      "photos": true
    }
  }
}
```

## For the PC

| Setting | What it does |
|---|---|
| `name` | The name shown in the app |
| `answers` | `true` lets paired phones answer Bionic's questions, such as allowing a command |
| `gpuWatts` | Your graphics card's power limit, if NVIDIA's driver doesn't report one |
| `launcher` | Your own PowerShell script for loading models, instead of `Load-Model.ps1` |

## For each model

The part before the `{` is the model's key in LM Studio. `lms ls` lists the keys.

| Setting | What it does |
|---|---|
| `name` | The name shown in the app. Change it to anything you like |
| `label` | The name exactly as Bionic's model menu shows it. The bridge uses it to choose the model |
| `about` | The line under the name |
| `sizeGB` | Used to check that the model fits in memory before loading it |
| `photos` | `false` hides the photo button |
| `start` | Thinking level for new chats: `off`, `low`, `medium`, `high` or `xhigh`. Leave it out for the model's default |
| `context` | Optional. Loading is undone unless LM Studio used exactly this context length |
| `need` | Optional. Free memory required, in GB: `[RAM, virtual memory, GPU memory]` |
| `launcher` | A script of your own for this model only. It runs without any settings |

## How loading works

- Only one model is loaded at a time. The app unloads the other one first.
- `Load-Model.ps1` refuses to load a model that doesn't fit in the free RAM and GPU memory, because that can freeze a PC.
- Context length, GPU use and other options come from the settings you saved for the model in LM Studio.
- A model that nobody has used for 30 minutes is unloaded. You can turn that off in the app: tap the memory numbers at the top.
- Models that Bionic can see on your other computers through LM Link are left out. Set up the bridge on that computer instead.
