/**
 * Fetches collection JSON data from the decoupled Flask backend (`/api/<collection>`)
 * when `VITE_BACKEND_URL` is configured (or via Vite's `/api` dev proxy),
 * falling back cleanly to the static `/data/*.json` asset hosted on Firebase.
 */
let serverClockOffsetMs = 0;

function syncClockFromHeaders(headers: Headers): void {
  const dateHeader = headers.get('Date');
  if (!dateHeader) return;
  const serverMs = Date.parse(dateHeader);
  if (!Number.isNaN(serverMs)) {
    serverClockOffsetMs = serverMs - Date.now();
  }
}

export function getTrustedNowMs(): number {
  return Date.now() + serverClockOffsetMs;
}

const inFlightRequests = new Map<string, Promise<unknown>>();

export async function fetchCollectionData<T>(
  collection: string,
  staticJsonPath: string
): Promise<T> {
  const requestKey = `${collection}|${staticJsonPath}`;
  const existing = inFlightRequests.get(requestKey);
  if (existing) {
    return existing as Promise<T>;
  }

  const requestPromise = (async (): Promise<T> => {
    const backendBase = (import.meta.env.VITE_BACKEND_URL || '').replace(/\/+$/, '');
    const tryBackend = Boolean(backendBase) || import.meta.env.DEV;

    if (tryBackend) {
      try {
        const res = await fetch(`${backendBase}/api/${collection}`, { cache: 'no-store' });
        const contentType = res.headers.get('content-type') || '';
        if (res.ok && contentType.includes('application/json')) {
          syncClockFromHeaders(res.headers);
          return (await res.json()) as T;
        }
      } catch {
        // Backend server offline or unreachable — fall back to static JSON
      }
    }

    const staticRes = await fetch(staticJsonPath, { cache: 'no-store' });
    if (!staticRes.ok) {
      throw new Error(`Failed to fetch ${staticJsonPath} (${staticRes.status})`);
    }
    syncClockFromHeaders(staticRes.headers);
    return (await staticRes.json()) as T;
  })();

  inFlightRequests.set(requestKey, requestPromise);
  requestPromise.finally(() => {
    if (inFlightRequests.get(requestKey) === requestPromise) {
      inFlightRequests.delete(requestKey);
    }
  });

  return requestPromise;
}

