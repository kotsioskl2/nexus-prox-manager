let onUnauthorized: (() => void) | null = null;

export function setUnauthorizedHandler(fn: (() => void) | null) {
  onUnauthorized = fn;
}

export function triggerUnauthorized() {
  onUnauthorized?.();
}

/** Something other than NEXUS answered, such as the error or sign-in page of a proxy in front of it. */
export class NotNexusError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`NEXUS did not answer (HTTP ${status}).`);
    this.status = status;
  }
}

export async function api<T = any>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    ...(options.headers as Record<string, string> | undefined),
  };
  if (options.body && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(path, {
    credentials: 'same-origin',
    ...options,
    headers,
  });
  const text = await res.text();
  let data: any;
  try {
    data = JSON.parse(text);
  } catch {
    throw new NotNexusError(res.status);
  }
  if (res.status === 401 && !path.startsWith('/api/auth/login')) {
    onUnauthorized?.();
    throw new Error('Please sign in to continue.');
  }
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status}).`);
  }
  return data as T;
}
