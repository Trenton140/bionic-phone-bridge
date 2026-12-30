# Closes the running Bionic Phone bridge and opens it again. Paired phones stay paired.
$old = @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'bridge\.mjs' -and $_.CommandLine -match '--lan' })
foreach ($p in $old) {
    $shell = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ParentProcessId)"
    Stop-Process -Id $p.ProcessId
    if ($shell.Name -eq 'cmd.exe' -and $shell.CommandLine -match 'Start-Bridge') { Stop-Process -Id $shell.ProcessId -ErrorAction SilentlyContinue }
}
Start-Sleep 1
Start-Process explorer.exe "`"$PSScriptRoot\Start-Bridge.cmd`""
for ($i = 0; $i -lt 15 -and -not (Get-NetTCPConnection -LocalPort 8788 -State Listen -ErrorAction SilentlyContinue); $i++) { Start-Sleep 1 }
if (Get-NetTCPConnection -LocalPort 8788 -State Listen -ErrorAction SilentlyContinue) { 'Bridge is running.' } else { 'The bridge did not start. Open Start-Bridge.cmd to see why.' }
