# Prepares the bridge on this PC. Run it again whenever you add or remove a model in LM Studio; your own changes in machine.json are kept.
# It changes nothing outside this folder, except for one desktop shortcut, "Bionic for phone". It starts nothing and doesn't touch the firewall.
#   -Name          : the name the phone shows for this PC. The default is the computer's name.
#   -AllowAnswers  : a paired phone may answer Bionic's questions, such as allowing a command. -NoAnswers: it may only read them.
#   -NoShortcut    : don't make the desktop shortcut.
param([string]$Name, [switch]$AllowAnswers, [switch]$NoAnswers, [switch]$NoShortcut)
$ErrorActionPreference = 'Stop'
$problems = @()

# ---- what has to be installed ----
$node = Join-Path $PSScriptRoot 'node\node.exe'
if (-not (Test-Path $node)) { $node = (Get-Command node -ErrorAction SilentlyContinue).Source }
if (-not $node) { $problems += 'Node.js is missing. Install version 22.13 or newer from https://nodejs.org' }
elseif ([version]((& $node --version) -replace '^v' -replace '-.*') -lt [version]'22.13') { $problems += "Node.js $(& $node --version) is too old. Install version 22.13 or newer from https://nodejs.org" }
$openssl = @("$env:ProgramFiles\Git\mingw64\bin\openssl.exe", "$env:ProgramFiles\Git\usr\bin\openssl.exe", "$env:LOCALAPPDATA\Programs\Git\mingw64\bin\openssl.exe") | Where-Object { Test-Path $_ }
if (-not $openssl -and -not (Get-Command openssl -ErrorAction SilentlyContinue)) { $problems += 'OpenSSL is missing. Installing Git for Windows adds it: https://git-scm.com/download/win' }
$bionic = & (Join-Path $PSScriptRoot 'Find-Bionic.ps1')
if (-not $bionic) { $problems += 'Bionic is missing. Get it from https://lmstudio.ai' }
$lms = Join-Path $env:USERPROFILE '.lmstudio\bin\lms.exe'
if (-not (Test-Path $lms)) { $problems += 'LM Studio is missing, or was never opened. Get it from https://lmstudio.ai and open it once' }
if ($problems) { 'Fix this first, then run Setup.ps1 again:'; $problems | ForEach-Object { "  - $_" }; exit 1 }

# ---- the models on this PC. Models of other computers (LM Link) are left out ----
$found = @(& $lms ls --json | ConvertFrom-Json | ForEach-Object { $_ } | Where-Object { $_.type -eq 'llm' -and $null -eq $_.deviceIdentifier })
if (-not $found) { 'LM Studio has no models yet. Download one there, then run Setup.ps1 again.'; exit 1 }

$data = Join-Path $PSScriptRoot 'bridge\data'
New-Item -ItemType Directory -Force $data | Out-Null
$file = Join-Path $data 'machine.json'
$old = if (Test-Path $file) { [IO.File]::ReadAllText($file) | ConvertFrom-Json } else { $null }
if (-not $AllowAnswers -and -not $NoAnswers -and $null -eq $old.answers) {
    "Bionic asks before it runs commands or changes files. A paired phone can answer those questions."
    "That is handy away from home, but anyone holding your unlocked phone could allow a command on this PC."
    $AllowAnswers = (Read-Host 'Let a paired phone answer? (y/N)') -match '^\s*y'
}
$settings = [ordered]@{}
if ($old) { $old.PSObject.Properties | ForEach-Object { $settings[$_.Name] = $_.Value } }
if ($Name) { $settings.name = $Name } elseif (-not $settings.name) { $settings.name = $env:COMPUTERNAME }
if ($AllowAnswers) { $settings.answers = $true } elseif ($NoAnswers -or $null -eq $old.answers) { $settings.answers = $false }
$models = [ordered]@{}
foreach ($m in $found) {
    $kept = if ($old.models) { $old.models.PSObject.Properties[$m.modelKey] } else { $null }
    if ($kept) { $models[$m.modelKey] = $kept.Value; continue }
    $size = [math]::Round($m.sizeBytes / 1GB, 1)
    $about = @($m.paramsString, $m.quantization.name, $(if ($size) { [string]::Format([Globalization.CultureInfo]::InvariantCulture, '{0} GB', $size) })) | Where-Object { $_ }
    $models[$m.modelKey] = [ordered]@{ name = $m.displayName; label = $m.displayName; about = $about -join ', '; sizeGB = $size; photos = [bool]$m.vision }
}
$settings.models = $models
[IO.File]::WriteAllText($file, ($settings | ConvertTo-Json -Depth 8))

# ---- the small program that reads battery, fans and extra GPU temperatures, built from its source with the compiler in Windows ----
$exe = Join-Path $PSScriptRoot 'bridge\GpuTemps.exe'; $csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if (-not (Test-Path $exe) -and (Test-Path $csc)) { & $csc /nologo /platform:x64 /optimize "/out:$exe" (Join-Path $PSScriptRoot 'bridge\GpuTemps.cs') }
if (-not (Test-Path $exe)) { "Note: GpuTemps.exe wasn't built, so the app won't show the battery, fans or memory temperature. Everything else works." }

if (-not $NoShortcut) {
    $link = (New-Object -ComObject WScript.Shell).CreateShortcut((Join-Path ([Environment]::GetFolderPath('Desktop')) 'Bionic for phone.lnk'))
    $link.TargetPath = $bionic; $link.WorkingDirectory = Split-Path $bionic
    $link.Arguments = '--remote-debugging-port=0 --remote-debugging-address=127.0.0.1'
    $link.Save()
}
''
"This PC: $($settings.name). The phone may answer Bionic's questions: $(if ($settings.answers) { 'yes' } else { 'no' })."
"Models: $(($models.Values | ForEach-Object { $_.name }) -join ', ')"
''
'Next:'
'  1. .\Allow-Phone.ps1     lets phones on your home network reach the bridge (asks for admin permission)'
'  2. Close Bionic, then open it with the desktop shortcut "Bionic for phone"'
'  3. Start-Bridge.cmd      shows the address and pairing code to type into the app'
