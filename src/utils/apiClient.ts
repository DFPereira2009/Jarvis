type UnauthorizedListener = (reason: 'unauthorized' | 'expired') => void;

const unauthorizedListeners = new Set<UnauthorizedListener>();

const PUBLIC_AUTH_PATHS = new Set([
  '/api/health',
  '/api/auth/status',
  '/api/auth/setup',
  '/api/auth/login',
  '/api/auth/logout',
  '/api/devices/pair/complete',
]);

function extractPathname(input: RequestInfo | URL): string {
  try {
    if (typeof input === 'string') {
      if (input.startsWith('/')) return input.split('?')[0];
      return new URL(input).pathname;
    }
    if (input instanceof URL) return input.pathname;
    return new URL(input.url).pathname;
  } catch {
    return '';
  }
}

export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

/**
 * Auth-aware fetch wrapper for Jarvis backend API calls.
 * Relies on the server-issued HttpOnly session cookie (never localStorage or URL query strings)
 * and attaches X-Requested-With to satisfy CSRF checks on mutating requests.
 */
export async function apiFetch(
  input: RequestInfo | URL,
  init: RequestInit = {}
): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'JarvisClient');
  }

  const response = await fetch(input, {
    ...init,
    headers,
    credentials: init.credentials ?? 'same-origin',
  });

  if (response.status === 401) {
    const pathname = extractPathname(input);
    if (pathname.startsWith('/api/') && !PUBLIC_AUTH_PATHS.has(pathname)) {
      let reason: 'unauthorized' | 'expired' = 'unauthorized';
      try {
        const cloned = (await response.clone().json()) as { code?: string };
        if (cloned.code === 'SESSION_EXPIRED') {
          reason = 'expired';
        }
      } catch {
        // Ignore non-JSON error body
      }
      for (const listener of unauthorizedListeners) {
        listener(reason);
      }
    }
  }

  return response;
}
