import { vi } from 'vitest';

/** An API answer that fails, the way the NEXUS server reports it. */
export class Failure {
  constructor(
    public error: string,
    public status = 502,
    /** Anything else in the answer. */
    public more: object = {}
  ) {}
}

/** Answers fetch with the longest route contained in the URL. A route may be a value, a Failure, or a function returning either (or a promise of it). */
export function fakeApi(routes: Record<string, unknown>) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input);
    const key = Object.keys(routes)
      .filter((k) => url.includes(k))
      .sort((a, b) => b.length - a.length)[0];
    const route = key === undefined ? new Failure(`No fake answer for ${url}`, 404) : routes[key];
    const value = typeof route === 'function' ? await route(url, init) : route;
    const failed = value instanceof Failure;
    return new Response(JSON.stringify(failed ? { error: value.error, ...value.more } : value), {
      status: failed ? value.status : 200,
      headers: { 'content-type': 'application/json' },
    });
  });
}
