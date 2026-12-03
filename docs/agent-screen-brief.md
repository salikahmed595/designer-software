# Agent screen: watch the agent live on monitor 1

Brief of 2026-12-03. It builds on the two-monitor plan (`docs/two-monitor-plan.md`).

## The goal

Each designer has two monitors.
- **Monitor 1 is the agent's.** The real Photoshop and Illustrator windows sit there while Lumora's agent drives them. Next to them is a Lumora "Agent screen" panel. It shows what the agent is doing right now, which app it is using, its last steps, and a big **Pause — I'll fix it** button.
- **Monitor 2 is the designer's** own work.

If something goes wrong, the designer looks across, presses Pause, fixes it in the real window on monitor 1, and presses Resume. The agent then continues the same drawing session from the fixed file.

## What Lumora already had

- **A live view on each job page (slice C).** `server/capture.ps1` grabs the drawing app's window with `PrintWindow`, which works even when another window covers it. It is read-only and never talks to the app.
- **A log of the agent's steps** ("Illustrator: path draw fox/eyes").
- **Job controls:** Pause, Stop, "Tell the agent", rewind and redo.
- **An automatic pause** when an Adobe app closes mid-job.

What was missing:
- one screen that follows whichever job is drawing,
- a way to put the Adobe windows on monitor 1,
- a way to open that screen on monitor 1.

## Research

| Question | Finding | Used for |
|---|---|---|
| Can a web page open a window on the other monitor? | Yes. Chrome's Window Management API (Chrome 100+, also in Edge) has `window.getScreenDetails()`, which lists every screen with its position. The user is asked once for the "window management" permission. A popup can then be opened or moved to the second screen's coordinates. | The **Open agent screen** button. Without the permission, it opens a normal window that the designer drags across once. |
| Can Lumora move the Adobe windows to monitor 1 without stealing the designer's keyboard? | Yes, with `SetWindowPos` and `SWP_NOACTIVATE \| SWP_NOZORDER`. Microsoft's docs: without `SWP_NOACTIVATE` the window gets activated. A minimized or maximized window is first restored with `ShowWindow(SW_SHOWNOACTIVATE)`. Forum reports say "restore" calls can still take focus now and then, so Lumora only moves windows when you press the button, never on its own. | **Put Photoshop & Illustrator on the agent screen** (`server/screens.ps1`). |
| Which monitor is which? | .NET `Screen.AllScreens`, with the process marked DPI-aware so the numbers are real pixels. | The monitor picker. |
| Can the designer see the app even when it is behind another window? | Yes. `PrintWindow` with `PW_RENDERFULLCONTENT` draws a covered window. Lumora already uses it. | The panel also shows the live image of the app the agent used last. |
| Is it safe to click into Adobe while the agent works? | No (see the two-monitor plan): a script freezes the UI and the agent's calls fail as "busy". So the designer **pauses first**, then fixes. | The big Pause button and the "hands off" badge. |

Sources:
- [Window Management API (Chrome)](https://developer.chrome.com/docs/capabilities/web-apis/window-management)
- [Using the Window Management API (MDN)](https://developer.mozilla.org/en-US/docs/Web/API/Window_Management_API/Using)
- [SetWindowPos (Microsoft)](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setwindowpos)
- [Positioning objects on multiple display monitors (Microsoft)](https://learn.microsoft.com/en-us/windows/win32/gdi/positioning-objects-on-multiple-display-monitors)

## Layout of monitor 1

```
+--------------------------------------------+-------------+
|  Illustrator          |  Photoshop         | Agent screen |
|  (real window)        |  (real window)     | status badge |
|                       |                    | now: step    |
|                       |                    | last steps   |
|                       |                    | live image   |
|                       |                    | [ Pause ]    |
+--------------------------------------------+-------------+
```

- **Split** (default): Illustrator on the left, Photoshop in the middle, and the panel in a column on the right, 420 px or at most 30 % of the width.
- **Full**: both apps fill the area left of the panel, one on top of the other. This suits a small monitor. The panel's live image still shows the app the agent used last.
- **PhotoCraft and VectorCraft jobs** run headless, so there is no window to move. The panel's live image is the view.

## The Agent screen panel (`/?screen=agent`)

- **A badge** shows one of four states:
  - Drawing — hands off (green)
  - Needs you (amber): a gate, a question, or a pause waiting
  - Paused (amber)
  - Idle (grey)
- **What it shows:** the job, the pass and asset step, the app, the last 8 steps with times, and the live image.
- **Buttons:**
  - **Pause — I'll fix it**, while drawing.
  - **Resume**, while paused.
  - **Tell the agent**, a one-line message.
  - **Open in Lumora**, which brings the full job page up on monitor 2.
- **Notifications:** a desktop notification when a job needs the designer (gate, question, app closed). It never brings an Adobe window to the front.
- **Large type, dark background**, readable from the other monitor.

## Slices

1. **This slice:**
   - the monitor list and window placement (server),
   - the Agent screen panel,
   - the open-on-monitor-1 button,
   - the notifications.
2. **Hands-off auto-pause (built).** `server/hands-off.ps1` is a read-only watcher that runs only while an Adobe job is drawing and the switch on the Jobs page is on. Four times a second it reports:
   - the app in front,
   - the app under the mouse,
   - the time since the designer's last own input (`GetLastInputInfo`, which counts only real keyboard and mouse input, never the agent's COM calls),
   - whether a key or mouse button was pressed (no key names are logged).

   The job pauses with "Paused: you worked in Photoshop…" when, with fresh input (under 1.5 s), the designer does one of these:
   - types while Photoshop or Illustrator is in front,
   - clicks inside the one that is in front,
   - brings one to the front by hand.

   Moving the mouse across a window is not a touch. The watch arms only after the designer has been outside Adobe, so it pauses once per visit and never right after Resume while they are still in the app.
3. **Later:** an app lock and agent-named documents (`LUMORA_<job>_…`), from the two-monitor plan.

## Acceptance (this slice)

- `GET /api/production/screens` lists the monitors, the saved choice and the planned rectangles.
- `POST /api/production/screens {screen, layout, place: true}` saves the choice and moves the open Adobe windows without activating them. It reports, per app, whether the window was placed, not open, or failed.
- `/?screen=agent` shows the drawing job (else the job that needs the designer, else idle). Pause and Resume call the existing job actions.
- Unit tests cover the screen parsing, the layout maths, the badge choice and the popup features. The panel is checked in the browser.
- Not covered: Adobe's own behaviour when its window is moved while a script runs. It is expected to be harmless, because moving a window is not a command to the app, but it is not verified until the first real job runs (blocked by billing).
