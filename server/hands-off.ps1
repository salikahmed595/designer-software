# Lumora hands-off watch: read-only. Four times a second, one JSON line:
#   fg     process name of the window in front        under  process name of the window under the mouse
#   idle   ms since the designer's last own keyboard/mouse input (GetLastInputInfo: real input only, never COM calls)
#   mouse  a mouse button was pressed since the last line         keys  a key was pressed since the last line
# It never talks to any app, never moves or activates a window, and logs no key names.
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class LumoraHands {
  [StructLayout(LayoutKind.Sequential)] public struct LASTINPUTINFO { public uint cbSize; public uint dwTime; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [DllImport("user32.dll")] public static extern bool GetLastInputInfo(ref LASTINPUTINFO i);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern short GetAsyncKeyState(int vk);
  public static uint Idle() { var i = new LASTINPUTINFO(); i.cbSize = (uint)Marshal.SizeOf(i); GetLastInputInfo(ref i); return (uint)Environment.TickCount - i.dwTime; }
  public static uint PidOf(IntPtr h) { uint pid = 0; if (h != IntPtr.Zero) GetWindowThreadProcessId(h, out pid); return pid; }
  public static uint UnderMouse() { POINT p; if (!GetCursorPos(out p)) return 0; return PidOf(GetAncestor(WindowFromPoint(p), 2)); }
  // "Pressed" = down now or pressed since the last check (bit 0x8001).
  public static bool Pressed(int vk) { return (GetAsyncKeyState(vk) & 0x8001) != 0; }
  public static bool Mouse() { return Pressed(1) | Pressed(2) | Pressed(4); }
  public static bool Keys() { bool any = false; for (int vk = 8; vk < 255; vk++) { if (vk == 1 || vk == 2 || vk == 4 || vk == 5 || vk == 6) continue; if (Pressed(vk)) any = true; } return any; }
}
'@
$names = @{}
function Get-Name([uint32]$procId) {
  if ($procId -eq 0) { return $null }
  if (-not $names.ContainsKey($procId)) { try { $names[$procId] = (Get-Process -Id $procId).ProcessName } catch { $names[$procId] = $null } }
  return $names[$procId]
}
[LumoraHands]::Mouse() | Out-Null; [LumoraHands]::Keys() | Out-Null
while ($true) {
  try {
    $o = [ordered]@{
      fg = Get-Name ([LumoraHands]::PidOf([LumoraHands]::GetForegroundWindow()))
      under = Get-Name ([LumoraHands]::UnderMouse())
      idle = [int][LumoraHands]::Idle()
      mouse = [LumoraHands]::Mouse()
      keys = [LumoraHands]::Keys()
    }
    [Console]::Out.WriteLine(($o | ConvertTo-Json -Compress)); [Console]::Out.Flush()
  } catch { }
  if ($names.Count -gt 200) { $names.Clear() }
  Start-Sleep -Milliseconds 250
}
