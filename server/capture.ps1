# Lumora live view: grab one app window (Photoshop / Illustrator / PhotoCraft / VectorCraft) every few hundred ms.
# Read-only screen capture of that window's rectangle; it never talks to the app or its MCP connection.
# Each frame is written to -Out as a JPEG (via a temp file and a move); one JSON status line per frame on stdout.
param([Parameter(Mandatory)][string]$Names, [Parameter(Mandatory)][string]$Out, [int]$IntervalMs = 1200, [int]$MaxWidth = 1280)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class LumoraWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
}
'@
[LumoraWin]::SetProcessDPIAware() | Out-Null
$jpeg = [System.Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object { $_.MimeType -eq 'image/jpeg' }
$params = New-Object System.Drawing.Imaging.EncoderParameters 1
$params.Param[0] = New-Object System.Drawing.Imaging.EncoderParameter([System.Drawing.Imaging.Encoder]::Quality, [long]75)

function Write-Status($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); [Console]::Out.Flush() }

while ($true) {
  try {
    $p = Get-Process -Name ($Names -split ',') -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
    if (-not $p) { Write-Status @{ state = 'not-open' } }
    elseif ([LumoraWin]::IsIconic($p.MainWindowHandle)) { Write-Status @{ state = 'minimized'; app = $p.ProcessName } }
    else {
      $r = New-Object LumoraWin+RECT
      [LumoraWin]::GetWindowRect($p.MainWindowHandle, [ref]$r) | Out-Null
      $w = $r.Right - $r.Left; $h = $r.Bottom - $r.Top
      if ($w -lt 50 -or $h -lt 50) { Write-Status @{ state = 'not-open' } }
      else {
        $bmp = New-Object System.Drawing.Bitmap $w, $h
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $hdc = $g.GetHdc()
        # PW_RENDERFULLCONTENT (2): the window as drawn, even when another window covers it
        $ok = [LumoraWin]::PrintWindow($p.MainWindowHandle, $hdc, 2)
        $g.ReleaseHdc($hdc)
        if (-not $ok) { $g.CopyFromScreen($r.Left, $r.Top, 0, 0, $bmp.Size) }
        $g.Dispose()
        $scale = [Math]::Min(1.0, $MaxWidth / $w)
        $frame = if ($scale -lt 1) { New-Object System.Drawing.Bitmap $bmp, ([int]($w * $scale)), ([int]($h * $scale)) } else { $bmp }
        $tmp = "$Out.tmp"
        $frame.Save($tmp, $jpeg, $params)
        if ($frame -ne $bmp) { $frame.Dispose() }
        $bmp.Dispose()
        Move-Item -Force $tmp $Out
        Write-Status @{ state = 'ok'; app = $p.ProcessName; title = $p.MainWindowTitle; width = $w; height = $h }
      }
    }
  } catch { Write-Status @{ state = 'error'; error = $_.Exception.Message } }
  Start-Sleep -Milliseconds $IntervalMs
}
