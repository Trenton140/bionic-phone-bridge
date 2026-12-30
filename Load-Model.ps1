# Loads one model in LM Studio with the settings saved there, after checking that it fits in memory, and turns on LM Studio's local server.
# The bridge runs this when you load a model from the phone. You can also run it yourself:
#   .\Load-Model.ps1 -Model qwen/qwen3.5-9b
#   -SizeGB    : the model's size. Loading is refused when free RAM and GPU memory together can't hold it.
#   -Need...   : your own limits in GB, checked as well when given.
#   -Context   : when given, the model is unloaded again unless LM Studio really used this context length.
#   -CheckOnly : only check, load nothing.
param([Parameter(Mandatory)][string]$Model, [double]$SizeGB, [int]$Context, [double]$NeedRam, [double]$NeedCommit, [double]$NeedGpu, [switch]$CheckOnly)
[Threading.Thread]::CurrentThread.CurrentCulture = [Globalization.CultureInfo]::InvariantCulture # the bridge reads the numbers below
$lms = Join-Path $env:USERPROFILE '.lmstudio\bin\lms.exe'
if (-not (Test-Path $lms)) { "LM Studio's command line tool is missing: $lms"; exit 1 }

function Get-Loaded { @(& $lms ps --json | ConvertFrom-Json | ForEach-Object { $_ } | Where-Object { $null -eq $_.deviceIdentifier -and $_.type -eq 'llm' }) }
$loaded = Get-Loaded
if ($loaded | Where-Object { $_.modelKey -eq $Model }) { 'The model is already loaded.' }
else {
    if ($loaded) { "A different model is loaded: $($loaded[0].modelKey). Unload it first."; exit 1 }
    $os = Get-CimInstance Win32_OperatingSystem
    $ram = $os.FreePhysicalMemory / 1MB; $commit = $os.FreeVirtualMemory / 1MB; $gpu = 0
    if (Get-Command nvidia-smi -ErrorAction SilentlyContinue) { $gpu = [double](nvidia-smi --query-gpu=memory.free --format=csv,noheader,nounits | Measure-Object -Sum).Sum / 1024 }
    $rest = if ($SizeGB) { [math]::Max(0, $SizeGB + 2 - $gpu) } else { 0 } # what doesn't fit on the GPU goes to RAM; 2 GB stays free
    $low = $false
    foreach ($c in @(@('Free RAM', $ram, [math]::Max($NeedRam, $rest)), @('Free virtual memory', $commit, $NeedCommit), @('Free GPU memory', $gpu, $NeedGpu))) {
        $bad = $c[1] -lt $c[2]; if ($bad) { $low = $true }
        '{0,-20} {1,6:0.0} {2,6:0.0}  {3}' -f $c[0], $c[1], $c[2], $(if ($bad) { 'TOO LOW' } else { 'OK' })
    }
    if ($low) { 'There is not enough free memory. Nothing was loaded.'; exit 1 }
}
if ($CheckOnly) { 'Safe to load.'; exit 0 }
if (-not ($loaded | Where-Object { $_.modelKey -eq $Model })) {
    & $lms load $Model --identifier $Model -y
    if ($LASTEXITCODE -ne 0) { 'LM Studio could not load the model.'; exit 1 }
    $now = Get-Loaded | Where-Object { $_.identifier -eq $Model }
    if ($Context -and $now.contextLength -ne $Context) { & $lms unload $Model; "LM Studio used a context of $($now.contextLength) instead of $Context, so the model was unloaded."; exit 1 }
}
& $lms server start --port 1234 --bind 127.0.0.1
if ($LASTEXITCODE -ne 0) { "LM Studio's server did not start."; exit 1 }
'Ready.'
