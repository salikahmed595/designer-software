import { describe, expect, it } from 'vitest';
import { checkLocalRequest, type LocalRequest } from './local-only';

const ok = (over: Partial<LocalRequest> = {}): LocalRequest => ({
  method: 'GET', host: 'localhost:5173', origin: undefined, remoteAddress: '127.0.0.1', port: 5173, ...over,
});

describe('local-only requests (the dashboard is for the owner, on this PC)', () => {
  it('accepts the dashboard’s own requests on localhost and 127.0.0.1', () => {
    expect(checkLocalRequest(ok())).toEqual({ ok: true });
    expect(checkLocalRequest(ok({ host: '127.0.0.1:5173' }))).toEqual({ ok: true });
    expect(checkLocalRequest(ok({ method: 'POST', origin: 'http://localhost:5173' }))).toEqual({ ok: true });
    expect(checkLocalRequest(ok({ method: 'POST', host: '127.0.0.1:5173', origin: 'http://127.0.0.1:5173' }))).toEqual({ ok: true });
    expect(checkLocalRequest(ok({ remoteAddress: '::1' }))).toEqual({ ok: true });
    expect(checkLocalRequest(ok({ remoteAddress: '::ffff:127.0.0.1' }))).toEqual({ ok: true });
  });

  it('follows the port the server is really listening on', () => {
    expect(checkLocalRequest(ok({ host: 'localhost:5174', port: 5174 }))).toEqual({ ok: true });
    expect(checkLocalRequest(ok({ host: 'localhost:5173', port: 5174 })).ok).toBe(false);
  });

  it('rejects any other Host header (DNS rebinding)', () => {
    for (const host of ['evil.example:5173', 'localhost.evil.example:5173', 'localhost', '127.0.0.1', 'localhost:80', '192.168.1.20:5173', '0.0.0.0:5173', '[::1]:5173', '', undefined]) {
      const r = checkLocalRequest(ok({ host }));
      expect(r.ok, String(host)).toBe(false);
      expect(!r.ok && r.status).toBe(403);
    }
  });

  it('rejects a request that did not come from this computer, whatever its headers say', () => {
    for (const remoteAddress of ['192.168.1.20', '10.0.0.5', '8.8.8.8', '::ffff:192.168.1.20', '', undefined]) {
      expect(checkLocalRequest(ok({ remoteAddress })).ok, String(remoteAddress)).toBe(false);
    }
  });

  it('rejects a web page on another site, for reads and for writes', () => {
    for (const origin of ['https://evil.example', 'http://localhost:9999', 'http://localhost.evil.example:5173', 'https://localhost:5173', 'null', 'not a url']) {
      expect(checkLocalRequest(ok({ origin })).ok, `GET ${origin}`).toBe(false);
      expect(checkLocalRequest(ok({ method: 'POST', origin })).ok, `POST ${origin}`).toBe(false);
    }
  });

  it('requires an Origin on anything that changes state (a browser always sends one)', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      expect(checkLocalRequest(ok({ method })).ok, method).toBe(false);
      expect(checkLocalRequest(ok({ method, origin: 'http://localhost:5173' })).ok, method).toBe(true);
    }
    expect(checkLocalRequest(ok({ method: 'GET' })).ok).toBe(true);
    expect(checkLocalRequest(ok({ method: 'HEAD' })).ok).toBe(true);
  });

  it('gives a plain reason and never echoes the header back', () => {
    const r = checkLocalRequest(ok({ host: 'evil.example:5173' }));
    expect(!r.ok && r.error).toMatch(/only accepts requests from this computer/i);
    expect(JSON.stringify(r)).not.toContain('evil.example');
  });
});
