# Builds BionicPhoneSetup.exe with the C# compiler that is part of Windows. The Android app has its own script: app/build.sh.
#   -Node : the node.exe to put inside. The default is the one installed here.
param([string]$Node = (Get-Command node).Source, [switch]$AllowOldNode)
$ErrorActionPreference = 'Stop'
$root = $PSScriptRoot; $out = Join-Path $root 'build'; $files = Join-Path $out 'files'
$csc = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$Node = & $Node -p "require('fs').realpathSync.native(process.execPath)"
$have = [version]((& $Node --version) -replace '^v' -replace '-.*')
if ($have -lt [version]'22.13') { throw 'Node.js 22.13 or newer is needed.' }
# This node.exe is what other people get, so it has to have the latest security fixes. Raise this with every release: https://nodejs.org/en/blog/vulnerability
$safe = [version]'24.24.0'
if ($have -lt $safe -and -not $AllowOldNode) { throw "Node.js $have misses security fixes. Use $safe or newer (-Node path), or -AllowOldNode for a build that stays on this PC." }
if ((Get-AuthenticodeSignature $Node).Status -ne 'Valid') { throw "This node.exe isn't signed by its makers: $Node" }
if (Test-Path $files) { Remove-Item -LiteralPath $files -Recurse -Force }
New-Item -ItemType Directory -Force "$files\bridge\ui", "$files\node" | Out-Null
function Build($name, $sources, $more) { & $csc /nologo /optimize /warnaserror /target:winexe /platform:x64 "/win32icon:$root\tray\icon.ico" "/win32manifest:$root\tray\app.manifest" "/out:$name" $more @($sources | ForEach-Object { "$root\tray\$_" }); if ($LASTEXITCODE) { throw "Building $name failed." } }
$wpf = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319"; & $csc /nologo /platform:x64 /optimize /warnaserror "/out:$files\bridge\Pictures.exe" "/r:$wpf\WPF\PresentationCore.dll" "/r:$wpf\WPF\WindowsBase.dll" "/r:$wpf\System.Xaml.dll" "$root\bridge\Pictures.cs"; if ($LASTEXITCODE) { throw 'Building Pictures failed.' }
& $csc /nologo /platform:x64 /optimize /warnaserror "/out:$files\bridge\GpuTemps.exe" "$root\bridge\GpuTemps.cs"; if ($LASTEXITCODE) { throw 'Building GpuTemps failed.' }
Build "$files\BionicPhoneBridge.exe" @('Tray.cs', 'Bridge.cs', 'Windows.cs', 'Forms.cs', 'Network.cs', 'Version.cs') @('/r:Microsoft.CSharp.dll', '/r:System.Web.Extensions.dll', '/r:System.Security.dll', '/r:System.Core.dll')
Copy-Item "$root\bridge\*.mjs" "$files\bridge" -Exclude *.test.mjs; Copy-Item "$root\bridge\ui\*" "$files\bridge\ui"; Copy-Item "$root\bridge\phonon" "$files\bridge" -Recurse; & $Node "$root\scripts\get-ort.mjs"; if ($LASTEXITCODE) { throw 'Getting ONNX Runtime failed.' }
Copy-Item "$root\bridge\ort" "$files\bridge" -Recurse; Copy-Item "$root\tray\ORT-LICENSE.txt" "$files\bridge\ort\LICENSE.txt"; if ((Get-AuthenticodeSignature "$files\bridge\ort\onnxruntime.dll").Status -ne 'Valid') { throw "onnxruntime.dll isn't signed by Microsoft." }
Copy-Item $Node "$files\node\node.exe"; Copy-Item "$root\LICENSE" $files; Copy-Item "$root\tray\NODE-LICENSE.txt" "$files\node\LICENSE.txt"
$zip = Join-Path $out 'files.zip'; if (Test-Path $zip) { Remove-Item -LiteralPath $zip }
Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($files, $zip, 'Optimal', $false)
Build "$out\BionicPhoneSetup.exe" @('Setup.cs', 'Network.cs', 'Version.cs') @('/r:System.IO.Compression.dll', '/r:System.Core.dll', '/r:Microsoft.CSharp.dll', "/resource:$zip,files.zip")
if (Test-Path $zip) { Remove-Item -LiteralPath $zip }
Get-Item "$out\BionicPhoneSetup.exe" | ForEach-Object { "$($_.FullName)  $([math]::Round($_.Length / 1MB, 1)) MB" }
