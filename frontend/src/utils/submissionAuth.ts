import { useEffect, useState } from 'react';

export interface FormAuthSession {
  token: string;
  expiresAt: number;
  apiBase: string;
}

const SESSION_TOKEN_KEY = 'gc_form_session_token';
const SESSION_EXPIRES_KEY = 'gc_form_session_expires_at';
const SESSION_API_BASE_KEY = 'gc_form_session_api_base';

let memorySession: FormAuthSession | null = null;
let lifecycleInitialized = false;
let expiryTimerId: number | null = null;
const terminatedTokens = new Set<string>();
const listeners = new Set<(session: FormAuthSession | null) => void>();

const INITIAL_LANDING_PATH =
  typeof window !== 'undefined' ? window.location.pathname.replace(/\/+$/, '') || '/' : '';
let directScrollConsumed = false;

export function shouldAutoScrollOnDirectRegistrationRoute(currentPathname: string): boolean {
  if (typeof window === 'undefined' || directScrollConsumed) return false;
  const cleanCurrent = currentPathname.replace(/\/+$/, '') || '/';
  const idx = window.history.state && typeof window.history.state.idx === 'number' ? window.history.state.idx : 0;
  if (cleanCurrent === INITIAL_LANDING_PATH && idx === 0) {
    directScrollConsumed = true;
    return true;
  }
  return false;
}

export function getConfiguredBackendBase(): string {
  return (import.meta.env.VITE_BACKEND_URL || '').replace(/\/+$/, '');
}

export function getApiBaseCandidates(): string[] {
  const configured = getConfiguredBackendBase();
  if (configured) return [configured];
  if (
    typeof window !== 'undefined' &&
    window.location.protocol === 'http:' &&
    !['localhost', '127.0.0.1'].includes(window.location.hostname)
  ) {
    return ['', 'http://localhost:8080'];
  }
  return [''];
}

let detectedBasePromise: Promise<string> | null = null;

export async function resolvePreferredApiBase(): Promise<string> {
  const configured = getConfiguredBackendBase();
  if (configured) return configured;
  if (
    typeof window === 'undefined' ||
    ['localhost', '127.0.0.1'].includes(window.location.hostname) ||
    window.location.protocol === 'https:'
  ) {
    return '';
  }
  if (!detectedBasePromise) {
    detectedBasePromise = (async () => {
      try {
        const res = await fetch('/api/health', { cache: 'no-store' });
        if (res.ok) return '';
      } catch {
        // Ignore
      }
      if (window.location.protocol === 'http:') {
        try {
          const ctrl = new AbortController();
          const tid = window.setTimeout(() => ctrl.abort(), 1200);
          const localRes = await fetch('http://localhost:8080/api/health', {
            cache: 'no-store',
            signal: ctrl.signal,
          });
          window.clearTimeout(tid);
          if (localRes.ok) return 'http://localhost:8080';
        } catch {
          // Local Flask server not running
        }
      }
      return '';
    })();
  }
  return detectedBasePromise;
}

export async function smartApiFetch(
  path: string,
  init: RequestInit = {},
  preferredBase?: string
): Promise<{ res: Response; apiBase: string }> {
  const base =
    preferredBase !== undefined ? preferredBase : await resolvePreferredApiBase();
  const candidates =
    preferredBase !== undefined
      ? [preferredBase]
      : [base, ...getApiBaseCandidates().filter((b) => b !== base)];

  let lastRes: Response | null = null;
  let lastBase = candidates[0] || '';
  let lastErr: unknown = null;

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    const url = `${candidate}${path}`;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(url, { cache: 'no-store', ...init });
        if (res.status === 503 && attempt < 2) {
          const retryHdr = Number(res.headers.get('Retry-After') || '0');
          if (retryHdr > 0) {
            await new Promise((r) => setTimeout(r, Math.min(4000, Math.max(500, retryHdr * 1000))));
            continue;
          }
        }
        if (
          !res.ok &&
          [404, 405, 501, 503].includes(res.status) &&
          i < candidates.length - 1
        ) {
          lastRes = res;
          lastBase = candidate;
          break;
        }
        return { res, apiBase: candidate };
      } catch (err) {
        lastErr = err;
        break;
      }
    }
  }

  if (lastRes) {
    return { res: lastRes, apiBase: lastBase };
  }
  throw lastErr || new Error('Backend server is unreachable.');
}

function notifyListeners(session: FormAuthSession | null): void {
  listeners.forEach((cb) => cb(session));
}

function scheduleExpiryTimeout(session: FormAuthSession | null): void {
  if (expiryTimerId !== null && typeof window !== 'undefined') {
    window.clearTimeout(expiryTimerId);
    expiryTimerId = null;
  }
  if (!session || typeof window === 'undefined') return;
  const remainingMs = session.expiresAt - Date.now();
  if (remainingMs <= 0) {
    void terminateFormSession('expired');
    return;
  }
  expiryTimerId = window.setTimeout(() => {
    void terminateFormSession('expired');
  }, Math.min(remainingMs + 50, 2_147_483_647));
}

export function getStoredFormSession(): FormAuthSession | null {
  if (typeof window === 'undefined') return memorySession;

  let token = memorySession?.token || '';
  let expiresAt = memorySession?.expiresAt || 0;
  let apiBase = memorySession?.apiBase || '';

  if (!token) {
    try {
      token = window.sessionStorage.getItem(SESSION_TOKEN_KEY) || '';
      expiresAt = Number(window.sessionStorage.getItem(SESSION_EXPIRES_KEY) || '0');
      apiBase = window.sessionStorage.getItem(SESSION_API_BASE_KEY) || '';
    } catch {
      return null;
    }
  }

  if (!token || !expiresAt || Number.isNaN(expiresAt)) {
    return null;
  }

  if (Date.now() >= expiresAt) {
    void terminateFormSession('expired');
    return null;
  }

  const session: FormAuthSession = { token, expiresAt, apiBase };
  memorySession = session;
  return session;
}

export function clearLocalFormSession(): void {
  memorySession = null;
  if (expiryTimerId !== null && typeof window !== 'undefined') {
    window.clearTimeout(expiryTimerId);
    expiryTimerId = null;
  }
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
      window.sessionStorage.removeItem(SESSION_EXPIRES_KEY);
      window.sessionStorage.removeItem(SESSION_API_BASE_KEY);
    } catch {
      // Ignore storage access restrictions
    }
  }
  notifyListeners(null);
}

export function setFormSession(token: string, expiresAt: number, apiBase = ''): FormAuthSession {
  const session: FormAuthSession = { token, expiresAt, apiBase };
  terminatedTokens.delete(token);
  memorySession = session;
  if (typeof window !== 'undefined') {
    try {
      window.sessionStorage.setItem(SESSION_TOKEN_KEY, token);
      window.sessionStorage.setItem(SESSION_EXPIRES_KEY, String(expiresAt));
      window.sessionStorage.setItem(SESSION_API_BASE_KEY, apiBase);
    } catch {
      // Ignore storage access restrictions
    }
  }
  scheduleExpiryTimeout(session);
  notifyListeners(session);
  return session;
}

export async function terminateFormSession(
  reason: 'leave' | 'expired' | 'manual' = 'manual'
): Promise<void> {
  let active = memorySession;
  if (!active && typeof window !== 'undefined') {
    try {
      const token = window.sessionStorage.getItem(SESSION_TOKEN_KEY) || '';
      const expiresAt = Number(window.sessionStorage.getItem(SESSION_EXPIRES_KEY) || '0');
      const apiBase = window.sessionStorage.getItem(SESSION_API_BASE_KEY) || '';
      if (token) {
        active = { token, expiresAt, apiBase };
      }
    } catch {
      // Ignore
    }
  }

  clearLocalFormSession();
  if (!active?.token || terminatedTokens.has(active.token)) {
    return;
  }
  terminatedTokens.add(active.token);

  const terminateUrl = `${active.apiBase || getConfiguredBackendBase()}/api/form-auth/terminate`;
  const payload = JSON.stringify({ token: active.token, reason });

  if (reason === 'leave' && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
    try {
      const sent = navigator.sendBeacon(
        terminateUrl,
        new Blob([payload], { type: 'text/plain' })
      );
      if (sent) return;
    } catch {
      // Fall back to keepalive fetch
    }
  }

  try {
    await fetch(terminateUrl, {
      method: 'POST',
      keepalive: true,
      headers: { 'Content-Type': 'text/plain' },
      body: payload,
    });
  } catch {
    // Best-effort server termination when unloading
  }
}

export function initSubmissionAuthLifecycle(): () => void {
  if (typeof window === 'undefined') return () => {};
  const existing = getStoredFormSession();
  if (existing) {
    scheduleExpiryTimeout(existing);
  }

  if (lifecycleInitialized) return () => {};
  lifecycleInitialized = true;

  const handleLeave = () => {
    void terminateFormSession('leave');
  };
  const handlePageHide = (e: PageTransitionEvent) => {
    if (!e.persisted) {
      void terminateFormSession('leave');
    }
  };
  const handlePopState = () => {
    void terminateFormSession('leave');
  };

  window.addEventListener('beforeunload', handleLeave);
  window.addEventListener('pagehide', handlePageHide);
  window.addEventListener('popstate', handlePopState);

  return () => {
    window.removeEventListener('beforeunload', handleLeave);
    window.removeEventListener('pagehide', handlePageHide);
    window.removeEventListener('popstate', handlePopState);
    lifecycleInitialized = false;
  };
}

export function subscribeFormSession(cb: (session: FormAuthSession | null) => void): () => void {
  listeners.add(cb);
  return () => {
    listeners.delete(cb);
  };
}

export function useFormSession(): {
  session: FormAuthSession | null;
  remainingSeconds: number;
} {
  const [session, setSession] = useState<FormAuthSession | null>(() => getStoredFormSession());
  const [remainingSeconds, setRemainingSeconds] = useState<number>(() => {
    const s = getStoredFormSession();
    return s ? Math.max(0, Math.floor((s.expiresAt - Date.now()) / 1000)) : 0;
  });

  useEffect(() => {
    const sync = (next: FormAuthSession | null) => {
      setSession(next);
      setRemainingSeconds(next ? Math.max(0, Math.floor((next.expiresAt - Date.now()) / 1000)) : 0);
    };
    const unsub = subscribeFormSession(sync);
    const interval = window.setInterval(() => {
      const current = getStoredFormSession();
      if (!current) {
        setSession(null);
        setRemainingSeconds(0);
      } else {
        setSession(current);
        setRemainingSeconds(Math.max(0, Math.floor((current.expiresAt - Date.now()) / 1000)));
      }
    }, 1000);
    return () => {
      unsub();
      window.clearInterval(interval);
    };
  }, []);

  return { session, remainingSeconds };
}

export function formatRemainingDuration(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function fallbackSha256Hex(ascii: string): string {
  const rightRotate = (value: number, amount: number) =>
    (value >>> amount) | (value << (32 - amount));

  const mathPow = Math.pow;
  const maxWord = mathPow(2, 32);
  let result = '';
  const words: number[] = [];
  const asciiBitLength = ascii.length * 8;

  const hash: number[] = [];
  const k: number[] = [];
  let primeCounter = 0;

  const isComposite: Record<number, number> = {};
  for (let candidate = 2; primeCounter < 64; candidate++) {
    if (!isComposite[candidate]) {
      for (let i = 0; i < 313; i += candidate) {
        isComposite[i] = candidate;
      }
      hash[primeCounter] = (mathPow(candidate, 0.5) * maxWord) | 0;
      k[primeCounter++] = (mathPow(candidate, 1 / 3) * maxWord) | 0;
    }
  }

  ascii += '\x80';
  while ((ascii.length % 64) - 56) ascii += '\x00';
  for (let i = 0; i < ascii.length; i++) {
    const j = ascii.charCodeAt(i);
    words[i >> 2] |= j << (((3 - i) % 4) * 8);
  }
  words[words.length] = (asciiBitLength / maxWord) | 0;
  words[words.length] = asciiBitLength;

  for (let j = 0; j < words.length; ) {
    const w = words.slice(j, (j += 16));
    const oldHash = hash.slice(0);
    for (let i = 0; i < 64; i++) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const a = hash[0];
      const e = hash[4];
      const temp1 =
        hash[7] +
        (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) +
        ((e & hash[5]) ^ (~e & hash[6])) +
        k[i] +
        (w[i] =
          i < 16
            ? w[i]
            : (w[i - 16] +
                (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15 >>> 3)) +
                w[i - 7] +
                (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2 >>> 10))) |
              0);
      const temp2 =
        (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) +
        ((a & hash[1]) ^ (a & hash[2]) ^ (hash[1] & hash[2]));
      hash[7] = hash[6];
      hash[6] = hash[5];
      hash[5] = hash[4];
      hash[4] = (hash[3] + temp1) | 0;
      hash[3] = hash[2];
      hash[2] = hash[1];
      hash[1] = hash[0];
      hash[0] = (temp1 + temp2) | 0;
    }
    for (let i = 0; i < 8; i++) {
      hash[i] = (hash[i] + oldHash[i]) | 0;
    }
  }

  for (let i = 0; i < 8; i++) {
    for (let j = 3; j + 1; j--) {
      const b = (hash[i] >> (j * 8)) & 255;
      result += (b < 16 ? '0' : '') + b.toString(16);
    }
  }
  return result;
}

async function sha256Hex(input: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof TextEncoder !== 'undefined') {
    const encoded = new TextEncoder().encode(input);
    const digest = await crypto.subtle.digest('SHA-256', encoded);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return fallbackSha256Hex(input);
}

export async function solvePowChallenge(
  powPrefix: string,
  difficulty = 4,
  signal?: AbortSignal
): Promise<string> {
  const targetPrefix = '0'.repeat(difficulty);
  let nonce = 0;
  while (true) {
    if (signal?.aborted) {
      throw new Error('Challenge aborted');
    }
    const candidate = String(nonce);
    const hex = await sha256Hex(`${powPrefix}:${candidate}`);
    if (hex.startsWith(targetPrefix)) {
      return candidate;
    }
    nonce++;
    if (nonce % 400 === 0) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }
}

