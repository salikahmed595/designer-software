# Lumora desktop launcher. One click: check this PC, start the studio on this computer only, open it in its own window.
#   Lumora.ps1             start (or just reopen the window if it is already running)
#   Lumora.ps1 -Stop       stop the studio started by this launcher
#   Lumora.ps1 -CheckOnly  run the checks, print the result, start nothing
# Subscription login only: it never sets or passes a credential, and it refuses to start while one is set on this PC.
param([switch]$Stop, [switch]$CheckOnly)
$ErrorActionPreference = 'Stop'

$Root = Split-Path -Parent $PSScriptRoot
$Url = 'http://127.0.0.1:5173'
$Data = Join-Path $env:LOCALAPPDATA 'Lumora'
$PidFile = Join-Path $Data 'server.pid'
$Log = Join-Path $Data 'lumora.log'
$Blocking = @('ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN')
New-Item -ItemType Directory -Force $Data | Out-Null

function Write-Log([string]$text) { Add-Content -Path (Join-Path $Data 'launcher.log') -Value "$(Get-Date -Format s) $text" }

function Stop-WithMessage([string]$text, [int]$code) {
  Write-Log "BLOCKED ($code): $text"
  if ($CheckOnly) { Write-Output "BLOCKED: $text" }
  else {
    Add-Type -AssemblyName System.Windows.Forms
    [System.Windows.Forms.MessageBox]::Show($text, 'Lumora', 'OK', 'Warning') | Out-Null
  }
  exit $code
}

function Test-Up {
  try { return (Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 2).StatusCode -eq 200 } catch { return $false }
}

function Stop-Server {
  if (-not (Test-Path $PidFile)) { return $false }
  $id = [int](Get-Content $PidFile -TotalCount 1)
  Remove-Item $PidFile -Force
  $p = Get-Process -Id $id -ErrorAction SilentlyContinue
  # Only ever stop the command window this launcher started (and the studio inside it).
  if ($p -and $p.ProcessName -eq 'cmd') { & taskkill.exe /PID $id /T /F | Out-Null; return $true }
  return $false
}

if ($Stop) {
  $stopped = Stop-Server
  Write-Log "stop requested, stopped=$stopped"
  if (-not $stopped -and (Test-Up)) {
    Stop-WithMessage 'Lumora is running, but it was not started from this shortcut, so it was left alone. Close the window or program that started it.' 0
  }
  exit 0
}

# 1. No key or token may be set on this PC (same list as the server's own check). Only the name is ever shown.
$set = @()
foreach ($name in $Blocking) {
  foreach ($scope in 'Process', 'User', 'Machine') {
    $value = [Environment]::GetEnvironmentVariable($name, $scope)
    if ($value -and $value.Trim() -ne '') { $set += $name; break }
  }
}
if ($set.Count -gt 0) {
  Stop-WithMessage "Subscription login only. $($set -join ' and ') is set on this computer, so Lumora will not start. Remove it in Windows: Start > 'Edit environment variables for your account', delete it, then click Lumora again." 2
}

# 2. The programs Lumora needs.
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Stop-WithMessage 'Node.js was not found on this computer. Install Node.js, then click Lumora again.' 3 }
if (-not (Get-Command claude -ErrorAction SilentlyContinue)) { Stop-WithMessage 'Claude Code (the claude command) was not found on this computer. Install it and sign in, then click Lumora again.' 3 }
if (-not (Test-Path (Join-Path $Root 'node_modules\vite\bin\vite.js'))) { Stop-WithMessage "Lumora is not installed yet. Open a terminal in $Root and run: npm install" 3 }

# 3. Signed in with the Claude subscription (claude.ai), not a key.
$auth = $null
try { $auth = (& claude auth status 2>$null | Out-String) | ConvertFrom-Json } catch { $auth = $null }
if (-not $auth -or -not $auth.loggedIn) { Stop-WithMessage 'Claude is not signed in on this computer. Open a terminal, run: claude auth login   and sign in with your Claude subscription. Then click Lumora again.' 4 }
if ($auth.authMethod -ne 'claude.ai') { Stop-WithMessage "Claude is signed in with '$($auth.authMethod)', not with a Claude subscription. Run: claude auth logout   then: claude auth login   and choose your Claude subscription." 4 }

# 4. Photoshop and Illustrator: not needed to open the studio (the Jobs screen says which drawing apps are ready),
#    needed to draw. Where Creative Cloud installs them; reported, never a reason to stop.
function Find-AdobeApp([string]$folder, [string]$exe) {
  foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)}) | Where-Object { $_ }) {
    $hit = Get-ChildItem (Join-Path $base 'Adobe') -Directory -Filter "$folder*" -ErrorAction SilentlyContinue |
      ForEach-Object { Get-ChildItem $_.FullName -Recurse -Depth 4 -Filter $exe -ErrorAction SilentlyContinue } | Select-Object -First 1
    if ($hit) { return $hit.FullName }
  }
  return $null
}
$apps = [ordered]@{ Photoshop = Find-AdobeApp 'Adobe Photoshop' 'Photoshop.exe'; Illustrator = Find-AdobeApp 'Adobe Illustrator' 'Illustrator.exe' }
$open = @(Get-Process -Name 'Photoshop', 'Illustrator' -ErrorAction SilentlyContinue | ForEach-Object { $_.ProcessName } | Select-Object -Unique)
$adobeReport = ($apps.Keys | ForEach-Object { "${_}: $(if ($apps[$_]) { "installed$(if ($open -contains $_) { ', open' })" } else { 'not found' })" }) -join '; '
Write-Log "checks passed; plan=$($auth.subscriptionType); $adobeReport"

if ($CheckOnly) { Write-Output "OK: signed in with the Claude subscription ($($auth.subscriptionType)). $adobeReport."; exit 0 }

# 5. Start the studio on this computer only (the address is fixed in vite.config.ts), unless it is already running.
if (-not (Test-Up)) {
  Stop-Server | Out-Null
  $server = Start-Process -FilePath $env:ComSpec -WorkingDirectory $Root -WindowStyle Hidden -PassThru `
    -ArgumentList "/c node `"node_modules\vite\bin\vite.js`" > `"$Log`" 2>&1"
  Set-Content -Path $PidFile -Value $server.Id
  Write-Log "started studio, pid $($server.Id)"
  $deadline = (Get-Date).AddSeconds(90)
  while (-not (Test-Up)) {
    if ($server.HasExited -or (Get-Date) -gt $deadline) {
      Stop-Server | Out-Null
      Stop-WithMessage "Lumora could not start. The reason is in this file: $Log" 5
    }
    Start-Sleep -Milliseconds 500
  }
}

# 6. Open it in its own window, like an app. A separate browser profile keeps it apart from normal browsing.
$browser = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if ($browser) {
  Start-Process -FilePath $browser -ArgumentList "--app=$Url", "--user-data-dir=`"$(Join-Path $Data 'browser')`"", '--no-first-run', '--no-default-browser-check', '--window-size=1440,900'
} else {
  Start-Process $Url
}
Write-Log 'window opened'
exit 0
