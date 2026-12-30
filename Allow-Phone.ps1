# Lets phones on your home network reach the Bionic Phone bridge. Windows asks for admin permission.
#   -From : which addresses may connect. The default is this computer's own network, wherever it is.
#   -Undo : remove the rule again.
param([string[]]$From = @('LocalSubnet'), [switch]$Undo)
$From = @($From | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
foreach ($f in $From) { if ($f -ne 'LocalSubnet' -and $f -notmatch '^\d{1,3}(\.\d{1,3}){3}(/\d{1,2})?$') { "Not an address or range: $f"; exit 1 } }
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) {
    Start-Process powershell.exe -Verb RunAs -ArgumentList ("-NoProfile -NoExit -ExecutionPolicy Bypass -File `"$PSCommandPath`" -From `"$($From -join ',')`"" + $(if ($Undo) { ' -Undo' }))
    exit
}
$name = 'Bionic Phone bridge'
$node = Join-Path $PSScriptRoot 'node\node.exe'
if (-not (Test-Path $node)) { $node = (Get-Command node).Source }
Get-NetFirewallRule -DisplayName $name -ErrorAction SilentlyContinue | Remove-NetFirewallRule
if ($Undo) { Write-Host 'Rule removed.'; exit }
New-NetFirewallRule -DisplayName $name -Direction Inbound -Action Allow -Protocol TCP -LocalPort 8788 -RemoteAddress $From -Program $node | Out-Null
Write-Host "Done. Only $($From -join ', ') can reach port 8788." -ForegroundColor Green
