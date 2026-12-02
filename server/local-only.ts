/**
 * Lumora is for its owner, on this PC only. Every /api request must pass all of these:
 *   1. it really came from this computer (a loopback address) — whatever its headers claim;
 *   2. its Host header is exactly localhost:<port> or 127.0.0.1:<port> (stops DNS rebinding, where a web page's
 *      own domain is pointed at 127.0.0.1);
 *   3. if it has an Origin, that origin is the dashboard itself; and anything that changes state MUST have one
 *      (a browser always sends Origin on such requests, so a missing one is not the dashboard).
 * The server also listens on 127.0.0.1 only (vite.config.ts); these checks hold even if that is changed by mistake.
 */
export interface LocalRequest {
  method: string | undefined;
  host: string | undefined;
  origin: string | undefined;
  remoteAddress: string | undefined;
  /** the port the server is listening on */
  port: number | undefined;
}
export type LocalCheck = { ok: true } | { ok: false; status: 403; error: string };

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);
const SAFE_METHODS = new Set(['GET', 'HEAD']);
const REFUSED: LocalCheck = { ok: false, status: 403, error: 'Lumora only accepts requests from this computer’s own dashboard.' };

export function checkLocalRequest(r: LocalRequest): LocalCheck {
  if (!r.port || !LOOPBACK.has(r.remoteAddress ?? '')) return REFUSED;
  const hosts = [`localhost:${r.port}`, `127.0.0.1:${r.port}`];
  if (!hosts.includes((r.host ?? '').toLowerCase())) return REFUSED;
  const method = (r.method ?? 'GET').toUpperCase();
  if (r.origin === undefined) return SAFE_METHODS.has(method) ? { ok: true } : REFUSED;
  return hosts.some((h) => r.origin === `http://${h}`) ? { ok: true } : REFUSED;
}
