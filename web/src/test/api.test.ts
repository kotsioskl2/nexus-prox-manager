import { describe, expect, it, vi } from 'vitest';
import { NotNexusError, api, setUnauthorizedHandler } from '../lib/api';

describe('api() behind a proxy', () => {
  it.each([
    ['an error page', '<html>502 Bad Gateway</html>', 502],
    ['an empty error, as Caddy sends', '', 502],
    ['a sign-in page', '<!doctype html><title>Sign in</title>', 200],
  ])('does not take %s for an answer from NEXUS', async (_name, body, status) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(body, { status }));
    await expect(api('/api/overview')).rejects.toBeInstanceOf(NotNexusError);
  });
});

describe('api() 401 handling', () => {
  it('preserves wrong-password error on /api/auth/login without firing unauthorized handler', async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'Incorrect username or password.' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    );

    await expect(
      api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username: 'admin', password: 'wrong' }) })
    ).rejects.toThrow('Incorrect username or password.');
    expect(onUnauthorized).not.toHaveBeenCalled();
  });

  it('calls unauthorized handler on 401 for protected API routes', async () => {
    const onUnauthorized = vi.fn();
    setUnauthorizedHandler(onUnauthorized);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'Authentication required.' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    );

    await expect(api('/api/overview')).rejects.toThrow('Please sign in to continue.');
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});
