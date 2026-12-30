# Saves your own Google Gemini key for the phone app's voice typing. Only your Windows account can read it back.
#   -Remove : delete the saved key and go back to the phone's own voice typing.
param([switch]$Remove)
$file = Join-Path $PSScriptRoot 'bridge\data\gemini-key.txt'
if ($Remove) { if (Test-Path $file) { Remove-Item $file -Confirm:$false }; 'The key was removed.'; exit }
'Get a key at https://aistudio.google.com/apikey, then paste it here. It will not be shown.'
$key = Read-Host 'Gemini key' -AsSecureString
if ($key.Length -lt 20) { 'That does not look like a key. Nothing was saved.'; exit 1 }
ConvertFrom-SecureString $key | Set-Content -LiteralPath $file -Encoding ascii
'Saved. The microphone in the app now uses Gemini.'
