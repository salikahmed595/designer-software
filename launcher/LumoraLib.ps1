# Helpers for the Lumora launcher (dot-sourced by Lumora.ps1; tested on their own in server/launcher.test.ts).

# Lumora is up only when its own bridge answers its health check; any other program on the port does not count.
function Test-LumoraUp([string]$Url) {
  try {
    $r = Invoke-WebRequest -UseBasicParsing -Uri "$Url/api/production/health" -TimeoutSec 2
    if ($r.StatusCode -ne 200) { return $false }
    return (($r.Content | ConvertFrom-Json).online -eq $true)
  } catch { return $false }
}

# Stop the studio this launcher started. The pid file is only a hint: a corrupt file is removed, and a PID that
# Windows gave to another program since then is left alone (only cmd.exe running this studio's vite is stopped).
function Stop-LumoraServer([string]$PidFile) {
  if (-not (Test-Path $PidFile)) { return $false }
  $id = 0
  try { $id = [int]((Get-Content $PidFile -TotalCount 1 -ErrorAction Stop) -replace '[^0-9]', '') } catch { $id = 0 }
  Remove-Item $PidFile -Force -ErrorAction SilentlyContinue
  if ($id -le 0) { return $false }
  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
  if ($p -and $p.Name -eq 'cmd.exe' -and $p.CommandLine -match 'vite\\bin\\vite\.js') {
    & taskkill.exe /PID $id /T /F | Out-Null
    return $true
  }
  return $false
}
