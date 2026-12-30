# Runs when you sign in to Windows: opens Bionic the way the phone needs it, and the bridge. Leaves anything alone that is already open.
# It doesn't load a model. The app does that when you need it, so your memory stays free.
$log = Join-Path $PSScriptRoot 'startup.log'
function Note($t) { "$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')  $t" | Add-Content -LiteralPath $log -Encoding utf8; $t }
if ((Test-Path $log) -and (Get-Item $log).Length -gt 200KB) { Get-Content $log -Tail 200 | Set-Content "$log.new" -Encoding utf8; Move-Item "$log.new" $log -Force }
$bionicExe = Join-Path $env:LOCALAPPDATA 'Programs\Bionic\Bionic.exe'
if (-not (Test-Path $bionicExe)) { Note "Bionic isn't installed at $bionicExe."; exit 1 }
$main = @(Get-CimInstance Win32_Process -Filter "Name='Bionic.exe'" | Where-Object { $_.CommandLine -notmatch '--type=' })
if (-not $main) {
    Start-Process $bionicExe -ArgumentList '--remote-debugging-port=0', '--remote-debugging-address=127.0.0.1' -WindowStyle Minimized
    Note 'Opened Bionic for phone.'
} elseif ($main.CommandLine -match '--remote-debugging-port') { Note 'Bionic was already open for the phone.' }
else { Note 'Bionic is open, but not for the phone, so the app can only read. Close it and use the shortcut "Bionic for phone".' }
$listening = { Get-NetTCPConnection -LocalPort 8788 -State Listen -ErrorAction SilentlyContinue }
if (& $listening) { Note 'The bridge was already running.' }
else {
    Start-Process (Join-Path $PSScriptRoot 'Start-Bridge.cmd') -WindowStyle Minimized
    for ($i = 0; $i -lt 40 -and -not (& $listening); $i++) { Start-Sleep 1 }
    if (& $listening) { Note 'Started the bridge.' } else { Note 'The bridge did not start. Open Start-Bridge.cmd to see why.' }
}
