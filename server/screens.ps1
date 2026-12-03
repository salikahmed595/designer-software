# Lumora agent screen: list the monitors, or move one app's main window to a rectangle without activating it.
#   -Action list                                  JSON list of monitors (real pixels: the process is DPI-aware)
#   -Action place -Names Photoshop -X -Y -W -H    one JSON status line: placed | not-open | error
# It never talks to the app; SetWindowPos with SWP_NOACTIVATE keeps the designer's keyboard focus where it is.
param([Parameter(Mandatory)][ValidateSet('list', 'place')][string]$Action, [string]$Names = '', [int]$X = 0, [int]$Y = 0, [int]$W = 0, [int]$H = 0)
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class LumoraScreens {
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsZoomed(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetWindowPos(IntPtr h, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct WINDOWPLACEMENT { public int length, flags, showCmd; public POINT minPos, maxPos; public RECT normal; }
  [DllImport("user32.dll")] public static extern bool GetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT p);
  [DllImport("user32.dll")] public static extern bool SetWindowPlacement(IntPtr h, ref WINDOWPLACEMENT p);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
}
'@
[LumoraScreens]::SetProcessDPIAware() | Out-Null
function Write-Json($o) { [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress -Depth 3)) }

try {
  if ($Action -eq 'list') {
    Add-Type -AssemblyName System.Windows.Forms
    $list = @([System.Windows.Forms.Screen]::AllScreens | ForEach-Object {
      [ordered]@{ name = $_.DeviceName; primary = $_.Primary
        x = $_.Bounds.X; y = $_.Bounds.Y; w = $_.Bounds.Width; h = $_.Bounds.Height
        wx = $_.WorkingArea.X; wy = $_.WorkingArea.Y; ww = $_.WorkingArea.Width; wh = $_.WorkingArea.Height }
    })
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $list -Compress -Depth 3))
    exit 0
  }
  if ($W -lt 200 -or $H -lt 200) { Write-Json @{ state = 'error'; error = 'The rectangle is too small.' }; exit 0 }
  $p = Get-Process -Name ($Names -split ',') -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if (-not $p) { Write-Json @{ state = 'not-open' }; exit 0 }
  $hwnd = $p.MainWindowHandle
  if ([LumoraScreens]::IsIconic($hwnd) -or [LumoraScreens]::IsZoomed($hwnd)) {
    # Un-minimize / un-maximize straight into the target rectangle without activating it: the window's "normal"
    # placement becomes the target and it is shown with SW_SHOWNOACTIVATE (4).
    $wp = New-Object LumoraScreens+WINDOWPLACEMENT
    $wp.length = [System.Runtime.InteropServices.Marshal]::SizeOf($wp)
    [LumoraScreens]::GetWindowPlacement($hwnd, [ref]$wp) | Out-Null
    $wp.showCmd = 4; $wp.flags = 0
    $wp.normal.Left = $X; $wp.normal.Top = $Y; $wp.normal.Right = $X + $W; $wp.normal.Bottom = $Y + $H
    [LumoraScreens]::SetWindowPlacement($hwnd, [ref]$wp) | Out-Null
  }
  # SWP_NOZORDER (0x4) | SWP_NOACTIVATE (0x10)
  $ok = [LumoraScreens]::SetWindowPos($hwnd, [IntPtr]::Zero, $X, $Y, $W, $H, 0x14)
  # Report what Windows actually did, not what was asked: an app may keep itself maximized.
  $r = New-Object LumoraScreens+RECT
  [LumoraScreens]::GetWindowRect($hwnd, [ref]$r) | Out-Null
  $near = [Math]::Abs($r.Left - $X) -le 16 -and [Math]::Abs($r.Top - $Y) -le 16 -and [Math]::Abs(($r.Right - $r.Left) - $W) -le 32
  if (-not $ok) { Write-Json @{ state = 'error'; error = 'Windows refused to move the window (an elevated app cannot be moved by Lumora).' } }
  elseif ([LumoraScreens]::IsZoomed($hwnd) -or -not $near) { Write-Json @{ state = 'error'; error = 'It stayed maximized. Un-maximize it once (double-click its title bar), then press again.' } }
  else { Write-Json @{ state = 'placed' } }
} catch { Write-Json @{ state = 'error'; error = $_.Exception.Message } }
