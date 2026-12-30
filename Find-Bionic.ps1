# Gives the location of Bionic.exe, or nothing when Bionic isn't installed.
$places = @((Join-Path $env:LOCALAPPDATA 'Programs\Bionic\Bionic.exe'), (Join-Path $env:ProgramFiles 'Bionic\Bionic.exe'))
$lists = 'HKCU:', 'HKLM:' | ForEach-Object { "$_\Software\Microsoft\Windows\CurrentVersion\Uninstall\*" }
$places += Get-ItemProperty $lists -ErrorAction SilentlyContinue | Where-Object { $_.DisplayName -match '^(LM Studio )?Bionic\b' -and $_.DisplayIcon } | ForEach-Object { $_.DisplayIcon -replace ',-?\d+$' -replace '"' }
$places | Where-Object { $_ -like '*\Bionic.exe' -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
