/** Stops a child and everything it started. On Windows a shell child is cmd.exe; killing only it leaves the real program running. */
import { spawn, type ChildProcess } from 'node:child_process';

export function killTree(child: ChildProcess): void {
  if (process.platform === 'win32' && child.pid) {
    spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => child.kill());
  } else child.kill();
}

/** After the program exited (or was killed), how long to wait for its pipes to close before giving up on 'close'. */
export const CLOSE_GRACE_MS = 2000;
