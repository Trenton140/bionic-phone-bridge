# Lets phones on your home network reach the Bionic Phone bridge. Windows asks for admin permission.
#   -From : which addresses may connect. The default is this computer's own network, wherever it is.
#   -Undo : remove the rule again.
param([string[]]$From = @('LocalSubnet'), [switch]$Undo, [string]$Node)
$From = @($From | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
foreach ($f in $From) { if ($f -ne 'LocalSubnet' -and $f -notmatch '^\d{1,3}(\.\d{1,3}){3}(/\d{1,2})?$') { "Not an address or range: $f"; exit 1 } }
# The rule is for Node.js only. Its real location is needed: version managers often use a link or a small starter program.
if (-not $Undo -and -not $Node) {
    $found = Join-Path $PSScriptRoot 'node\node.exe'
    if (-not (Test-Path $found)) { $found = (Get-Command node -ErrorAction SilentlyContinue).Source }
    if ($found) { $Node = & $found -p "require('fs').realpathSync.native(process.execPath)" }
    if (-not $Node -or -not (Test-Path $Node)) { 'Node.js was not found, so nothing was changed. Install it from https://nodejs.org, then run this again.'; exit 1 }
}
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
    Start-Process powershell.exe -Verb RunAs -ArgumentList ("-NoProfile -NoExit -ExecutionPolicy Bypass -File `"$PSCommandPath`" -From `"$($From -join ',')`"" + $(if ($Undo) { ' -Undo' } else { " -Node `"$Node`"" }))
    exit
}
$name = 'Bionic Phone bridge'
Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
if ($Undo) { Write-Host 'Rule removed.'; exit }
New-NetFirewallRule -DisplayName $name -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8788 -RemoteAddress $From -Program $Node | Out-Null
Write-Host "Done. Only $($From -join ', ') can reach port 8788." -ForegroundColor Green
