# Puts "Lumora" on the Desktop and in the Start menu, and "Stop Lumora" in the Start menu. Run once; safe to run again.
$ErrorActionPreference = 'Stop'
$launcher = Join-Path $PSScriptRoot 'Lumora.ps1'
$root = Split-Path -Parent $PSScriptRoot
$data = Join-Path $env:LOCALAPPDATA 'Lumora'
New-Item -ItemType Directory -Force $data | Out-Null

# The icon: drawn here (a rounded dark tile with a glowing L), saved as a 256 px .ico.
$icon = Join-Path $data 'lumora.ico'
Add-Type -AssemblyName System.Drawing
$bmp = New-Object System.Drawing.Bitmap 256, 256
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.SmoothingMode = 'AntiAlias'
$g.TextRenderingHint = 'AntiAliasGridFit'
$g.Clear([System.Drawing.Color]::Transparent)
$tile = New-Object System.Drawing.Drawing2D.GraphicsPath
$r = 56; $s = 240; $o = 8
$tile.AddArc($o, $o, $r * 2, $r * 2, 180, 90)
$tile.AddArc($o + $s - $r * 2, $o, $r * 2, $r * 2, 270, 90)
$tile.AddArc($o + $s - $r * 2, $o + $s - $r * 2, $r * 2, $r * 2, 0, 90)
$tile.AddArc($o, $o + $s - $r * 2, $r * 2, $r * 2, 90, 90)
$tile.CloseFigure()
$rect = New-Object System.Drawing.Rectangle 0, 0, 256, 256
$fill = New-Object System.Drawing.Drawing2D.LinearGradientBrush $rect, ([System.Drawing.Color]::FromArgb(255, 18, 24, 20)), ([System.Drawing.Color]::FromArgb(255, 8, 10, 9)), 60
$g.FillPath($fill, $tile)
$glow = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 163, 255, 92)), 6
$g.DrawPath($glow, $tile)
$font = New-Object System.Drawing.Font 'Segoe UI', 132, ([System.Drawing.FontStyle]::Bold), ([System.Drawing.GraphicsUnit]::Pixel)
$fmt = New-Object System.Drawing.StringFormat
$fmt.Alignment = 'Center'; $fmt.LineAlignment = 'Center'
$ink = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 163, 255, 92))
$g.DrawString('L', $font, $ink, (New-Object System.Drawing.RectangleF 0, 0, 256, 250), $fmt)
$g.Dispose()
$png = New-Object System.IO.MemoryStream
$bmp.Save($png, [System.Drawing.Imaging.ImageFormat]::Png)
$bytes = $png.ToArray()
$out = New-Object System.IO.BinaryWriter ([System.IO.File]::Create($icon))
$out.Write([uint16]0); $out.Write([uint16]1); $out.Write([uint16]1)   # .ico header: one image
$out.Write([byte]0); $out.Write([byte]0); $out.Write([byte]0); $out.Write([byte]0)   # 256 x 256, no palette
$out.Write([uint16]1); $out.Write([uint16]32); $out.Write([uint32]$bytes.Length); $out.Write([uint32]22)
$out.Write($bytes); $out.Close(); $bmp.Dispose()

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
