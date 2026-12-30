# Makes Bionic and the bridge start when you sign in to Windows.
#   -Undo : stop doing that.
param([switch]$Undo)
$file = Join-Path ([Environment]::GetFolderPath('Startup')) 'Bionic Phone.lnk'
if ($Undo) { if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }; 'They no longer start by themselves.'; exit }
$s = (New-Object -ComObject WScript.Shell).CreateShortcut($file)
$s.TargetPath = "$env:WINDIR\System32\WindowsPowerShell\v1.0\powershell.exe"
$s.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSScriptRoot\Start-Everything.ps1`""
$s.WorkingDirectory = $PSScriptRoot
$s.Save()
"Added to startup: $file"
