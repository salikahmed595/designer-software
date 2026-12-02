# Puts "Lumora" on the Desktop and in the Start menu, and "Stop Lumora" in the Start menu. Run once; safe to run again.
$ErrorActionPreference = 'Stop'
$launcher = Join-Path $PSScriptRoot 'Lumora.ps1'
$root = Split-Path -Parent $PSScriptRoot
$data = Join-Path $env:LOCALAPPDATA 'Lumora'
New-Item -ItemType Directory -Force $data | Out-Null

# The app icon is drawn by Make-Icon.ps1 and kept next to this script.
$icon = Join-Path $PSScriptRoot 'lumora.ico'
if (-not (Test-Path $icon)) { & (Join-Path $PSScriptRoot 'Make-Icon.ps1') | Out-Null }

$shell = New-Object -ComObject WScript.Shell
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
function New-LumoraShortcut([string]$path, [string]$extra, [string]$about) {
  $link = $shell.CreateShortcut($path)
  $link.TargetPath = $powershell
  $link.Arguments = "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File `"$launcher`"$extra"
  $link.WorkingDirectory = $root
  $link.IconLocation = "$icon,0"
  $link.WindowStyle = 7
  $link.Description = $about
  $link.Save()
  Write-Output "Made: $path"
}
$desktop = [Environment]::GetFolderPath('Desktop')
$menu = Join-Path ([Environment]::GetFolderPath('Programs')) 'Lumora'
New-Item -ItemType Directory -Force $menu | Out-Null
New-LumoraShortcut (Join-Path $desktop 'Lumora.lnk') '' 'Open the Lumora artwork studio (this computer only)'
New-LumoraShortcut (Join-Path $menu 'Lumora.lnk') '' 'Open the Lumora artwork studio (this computer only)'
New-LumoraShortcut (Join-Path $menu 'Stop Lumora.lnk') ' -Stop' 'Stop the Lumora studio'
