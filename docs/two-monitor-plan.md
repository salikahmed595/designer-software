# Two monitors: Lumora's agent on one, the designer on the other

Research done 2026-12-03 from public sources (links at the end). Nothing here is built yet; it is the plan to choose from.

## The goal

Each designer has two screens. Screen 1 shows Lumora's agent drawing in Photoshop and Illustrator. On screen 2 the designer works on their own project at the same time.

## What limits us

1. **One copy of each app per Windows login.** Photoshop runs only one copy at a time (Adobe community experts say so; a second copy needs unsupported sandbox hacks). Illustrator appears to work the same way (not confirmed by a source).
2. **The agent and the designer cannot share one copy of an app safely.**
   - While a script runs, Photoshop's window freezes.
   - While the designer has a dialog open or is typing in a text layer, the agent's calls fail with "application is busy".
   - Both apps work on the *active* document. When the agent switches documents, the designer's view switches too.
3. **The Adobe licence allows one person, actively using the apps on one device at a time.** Adobe's help page (Sep 2026) says a user can be signed in on two devices but "can only actively use your Adobe apps on one device at a time". The General Terms say each licence is for one person. So a second PC, VM or Windows account running Adobe at the same time as the designer **needs a second seat**.
4. **Virtual machines and remote sessions are a bad fit.**
   - Adobe does not support Photoshop's GPU features in VMs or over remote desktop.
   - Hyper-V GPU partitioning is not supported on Windows 11 Pro hosts.
   - Running several remote desktop sessions on Windows 11 Pro breaks the Microsoft licence.
   - Windows Sandbox is wiped every time it closes.

## The options, simplest safe one first

| # | Setup | Truly simultaneous? | Extra cost | Risk |
|---|---|---|---|---|
| A | **Split the apps on one PC.** The agent draws in Lumora's own engines (PhotoCraft + VectorCraft, already built in, headless). The designer has Photoshop and Illustrator to themselves on screen 2. Screen 1 shows Lumora's live view. | Yes | None | The agent's files come from the Craft engines, not Adobe (still PSD + AI + EPS + PNG). |
| B | **Split by app.** The agent uses Illustrator while the designer uses Photoshop, or the other way round. | Yes, if they never need the same app | None | Breaks as soon as both need the same app; Lumora must lock the app. |
| C | **Take turns in one copy.** The agent draws only while the designer is away from Adobe and pauses the moment they touch it. | No | None | Slower. |
| D | **A dedicated agent PC with its own Adobe seat.** Screen 1 is plugged into it (second input or a KVM). | Yes, in real Adobe | A cheap PC with a real GPU plus a second Adobe seat | Cleanest Adobe-on-Adobe setup. |

Avoid: a VM with GPU partitioning on Windows 11 Pro, RDP Wrapper, Windows Sandbox, and using one Adobe seat on two devices at once.

**Recommendation.** Start with **A**, because it works today with no new licence: the job form already has "Draw with: PhotoCraft + VectorCraft". Add **B and C as guard rails** for jobs that must be drawn in real Adobe. Move to **D** when a studio needs real-Adobe drawing at the same time as the designer.

## Making it smoother for designers (to build, one small slice each)

1. **App lock (build first).** Lumora marks an Adobe app as "the agent's" or "the designer's". An Adobe job only starts on an app that is free or already the agent's. The header light shows who holds each app.
2. **Hands-off pause.** If the designer brings the agent's Adobe window to the front or clicks in it, the agent finishes its current step and pauses. It resumes once the designer has been away for N seconds. This builds on the app watch Lumora already has (`server/adobe-live.ts`).
3. **Name the agent's documents.** Agent documents get the name `LUMORA_<job>_…`. Before each step the agent finds its document by name and checks it is active. It never touches any other document, which also protects unsaved work such as "artwork.ai".
4. **Retry when the app is busy, and checkpoint.** Busy-app errors are retried with a backoff. Each pass is saved, so a pause or interruption resumes and does not start over.
5. **Put the designer's dialog settings back.** After every agent call, Photoshop's `displayDialogs` and Illustrator's `userInteractionLevel` are restored, and they are restored again after a crash.
6. **Fixed window places.** At start, a launcher puts the agent's windows on screen 1 without taking focus. It never pulls a window to the front.
7. **A pause hotkey.** A global "Pause agent" key, plus a visible "Agent drawing — hands off" badge on screen 1.
8. **Notify the designer instead of interrupting.** When a gate needs the designer, Lumora sends a desktop notification and never brings the Adobe window forward.

## Sources

- One copy of Photoshop: https://community.adobe.com/t5/photoshop-ecosystem-discussions/running-multiple-instances-of-photoshop-in-2025/m-p/15361250
- Photoshop freezes while a script runs: https://developer.adobe.com/photoshop/uxp/2022/ps-reference/
- "Application is busy" errors:
  - https://community.adobe.com/t5/photoshop-ecosystem-discussions/python-com-ports-and-cc-19-0/td-p/9571860
  - https://www.tech-artists.org/t/python-photoshop-com-problem-re-solidcolor/1778
- Illustrator's active document: https://community.adobe.com/t5/illustrator-discussions/how-to-switch-illustrator-documents-using-script/m-p/8364095
- Windows focus rules: https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setforegroundwindow
- Adobe licence:
  - https://helpx.adobe.com/download-install/apps/licensing-activation/activate-deactivate-apps/install-apps-number-of-computers.html
  - https://www.adobe.com/legal/terms.html
  - https://community.adobe.com/t5/photoshop-ecosystem-discussions/same-computer-two-different-sessions-same-adobe-account/m-p/14581076
- Remote desktop and GPU partitioning:
  - https://learn.microsoft.com/en-us/answers/questions/1857388/rdp-on-windows-11-for-multiple-user
  - https://learn.microsoft.com/en-us/windows-server/virtualization/hyper-v/gpu-partitioning
- Window placement: https://learn.microsoft.com/en-us/windows/powertoys/fancyzones

Unconfirmed points: that Illustrator runs only one copy; whether making a document active brings the window in front of other apps; whether Adobe counts an agent as a "person" for the licence.
