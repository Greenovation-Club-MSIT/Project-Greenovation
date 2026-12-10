import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AnimatePresence, motion } from 'motion/react';
import { Check, Loader2, RefreshCw, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { setFormSession, smartApiFetch } from '../../utils/submissionAuth';

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: string | HTMLElement,
        params: {
          sitekey: string;
          theme?: 'light' | 'dark' | 'auto';
          size?: 'normal' | 'compact' | 'flexible';
          appearance?: 'always' | 'execute' | 'interaction-only';
          callback?: (token: string) => void;
          'before-interactive-callback'?: () => void;
          'after-interactive-callback'?: () => void;
          'unsupported-callback'?: () => void;
          'error-callback'?: (errorCode?: string) => void;
          'expired-callback'?: () => void;
          'timeout-callback'?: () => void;
        }
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

interface ChallengeData {
  challengeId: string;
  mode?: string;
  siteKey?: string;
  expiresInSeconds: number;
}

interface HumanAuthModalProps {
  isOpen: boolean;
  scope: string;
  actionLabel?: string;
  onClose: () => void;
  onAuthenticated: (token: string, expiresAt: number, apiBase: string) => void;
}

const TURNSTILE_SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
let turnstileScriptPromise: Promise<void> | null = null;

export function preloadAuthScript(): void {
  if (typeof window === 'undefined') return;
  void loadAuthScript().catch(() => {});
}

function loadAuthScript(): Promise<void> {
  if (typeof window === 'undefined') return Promise.reject(new Error('Window unavailable'));
  if (window.turnstile) return Promise.resolve();
  if (turnstileScriptPromise) return turnstileScriptPromise;

  turnstileScriptPromise = new Promise<void>((resolve, reject) => {
    let settled = false;
    let pollId: number | null = null;
    let timeoutId: number | null = null;

    const finish = (ok: boolean, err?: Error) => {
      if (settled) return;
      settled = true;
      if (pollId !== null) window.clearInterval(pollId);
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      if (ok) {
        resolve();
      } else {
        turnstileScriptPromise = null;
        reject(err || new Error('Unable to load authentication service.'));
      }
    };

    const existing = document.querySelector<HTMLScriptElement>(
      'script[src^="https://challenges.cloudflare.com/turnstile/v0/api.js"]'
    );

    const attachScript = (replaceExisting: boolean) => {
      if (replaceExisting && existing) {
        existing.remove();
      }
      const target =
        !replaceExisting && existing
          ? existing
          : (() => {
              const s = document.createElement('script');
              s.src = TURNSTILE_SCRIPT_SRC;
              s.async = true;
              s.defer = true;
              document.head.appendChild(s);
              return s;
            })();

      const onLoad = () => {
        if (window.turnstile) finish(true);
      };
      const onError = () => {
        target.remove();
        finish(
          false,
          new Error('Unable to reach authentication service. Check your connection or ad-blocker.')
        );
      };

      target.addEventListener('load', onLoad, { once: true });
      target.addEventListener('error', onError, { once: true });

      pollId = window.setInterval(() => {
        if (window.turnstile) finish(true);
      }, 80);

      timeoutId = window.setTimeout(() => {
        target.remove();
        finish(false, new Error('Authentication script timed out. Please retry.'));
      }, 12000);
    };

    if (existing) {
      window.setTimeout(() => {
        if (!settled && !window.turnstile) {
          attachScript(true);
        }
      }, 1500);
      pollId = window.setInterval(() => {
        if (window.turnstile) finish(true);
      }, 80);
      return;
    }

    attachScript(false);
  });

  return turnstileScriptPromise;
}

export const HumanAuthModal: React.FC<HumanAuthModalProps> = ({
  isOpen,
  scope,
  onClose,
  onAuthenticated,
}) => {
  const [status, setStatus] = useState<'loading' | 'ready' | 'interactive' | 'verifying' | 'verified' | 'error'>(
    'loading'
  );
  const [error, setError] = useState('');
  const [stalled, setStalled] = useState(false);
  const [widgetCompact, setWidgetCompact] = useState(false);
  const [honeypot, setHoneypot] = useState('');

  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const stallTimerRef = useRef<number | null>(null);
  const renderTimerRef = useRef<number | null>(null);
  const honeypotRef = useRef('');
  const onAuthenticatedRef = useRef(onAuthenticated);

  useEffect(() => {
    honeypotRef.current = honeypot;
  }, [honeypot]);

  useEffect(() => {
    onAuthenticatedRef.current = onAuthenticated;
  }, [onAuthenticated]);

  const clearTimers = useCallback(() => {
    if (stallTimerRef.current !== null) {
      window.clearTimeout(stallTimerRef.current);
      stallTimerRef.current = null;
    }
    if (renderTimerRef.current !== null) {
      window.clearTimeout(renderTimerRef.current);
      renderTimerRef.current = null;
    }
  }, []);

  const removeWidget = useCallback(() => {
    if (widgetIdRef.current && window.turnstile) {
      try {
        window.turnstile.remove(widgetIdRef.current);
      } catch {
        // Ignore cleanup errors
      }
    }
    widgetIdRef.current = null;
  }, []);

  const verifyWithServer = useCallback(
    async (turnstileToken: string, challengeId: string, usedBase: string) => {
      clearTimers();
      setStalled(false);
      setStatus('verifying');
      setError('');

      try {
        const telemetry = {
          webdriver: Boolean((navigator as unknown as { webdriver?: boolean }).webdriver),
          screenWidth: window.screen?.width || window.innerWidth || 0,
          screenHeight: window.screen?.height || window.innerHeight || 0,
          languagesCount: navigator.languages?.length || (navigator.language ? 1 : 0),
        };

        const { res, apiBase: resolvedBase } = await smartApiFetch(
          '/api/form-auth/verify',
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              challengeId,
              turnstileToken,
              honeypot: honeypotRef.current,
              telemetry,
              scope,
            }),
          },
          usedBase
        );

        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          setStatus('error');
          setError(data.error || 'Authentication failed. Please retry.');
          if (widgetIdRef.current && window.turnstile) {
            try {
              window.turnstile.reset(widgetIdRef.current);
            } catch {}
          }
          return;
        }

        setStatus('verified');
        const session = setFormSession(data.token, data.expiresAt, resolvedBase);
        window.setTimeout(() => {
          onAuthenticatedRef.current(session.token, session.expiresAt, session.apiBase);
        }, 60);
      } catch (err: any) {
        setStatus('error');
        setError(err?.message || 'Unable to verify authentication.');
      }
    },
    [clearTimers, scope]
  );

  const initAuth = useCallback(async () => {
    clearTimers();
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    removeWidget();

    setStatus('loading');
    setError('');
    setStalled(false);

    let timedOut = false;
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      ctrl.abort();
    }, 12000);

    try {
      const [challengeOutcome] = await Promise.all([
        smartApiFetch('/api/form-auth/challenge', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ scope }),
          signal: ctrl.signal,
        }),
        loadAuthScript(),
      ]);
      window.clearTimeout(timeoutId);

      const { res, apiBase: resolvedBase } = challengeOutcome;
      const data = (await res.json().catch(() => ({}))) as ChallengeData & { error?: string };
      if (!res.ok) {
        setStatus('error');
        setError(data.error || `Authentication unavailable (${res.status})`);
        return;
      }

      const siteKey = (data.siteKey || import.meta.env.VITE_TURNSTILE_SITE_KEY || '').trim();
      if (!siteKey) {
        setStatus('error');
        setError('Authentication site key is not configured.');
        return;
      }

      // Wait one animation frame so container layout is measured cleanly without unnecessary delay
      await new Promise<void>((resolve) => {
        if (typeof window.requestAnimationFrame === 'function') {
          window.requestAnimationFrame(() => resolve());
        } else {
          renderTimerRef.current = window.setTimeout(resolve, 16);
        }
      });

      if (ctrl.signal.aborted || !containerRef.current || !window.turnstile) return;

      const viewportW = window.innerWidth || document.documentElement.clientWidth || 390;
      const useCompact = viewportW < 345;
      setWidgetCompact(useCompact);

      containerRef.current.innerHTML = '';
      setStatus('ready');

      stallTimerRef.current = window.setTimeout(() => {
        if (!ctrl.signal.aborted) {
          setStalled(true);
        }
      }, 12000);

      const wid = window.turnstile.render(containerRef.current, {
        sitekey: siteKey,
        theme: 'dark',
        size: useCompact ? 'compact' : 'normal',
        appearance: 'always',
        callback: (tsToken: string) => {
          void verifyWithServer(tsToken, data.challengeId, resolvedBase);
        },
        'before-interactive-callback': () => {
          clearTimers();
          setStalled(false);
          setStatus('interactive');
        },
        'after-interactive-callback': () => {
          setStatus('ready');
          clearTimers();
          stallTimerRef.current = window.setTimeout(() => {
            if (!ctrl.signal.aborted) {
              setStalled(true);
            }
          }, 12000);
        },
        'unsupported-callback': () => {
          clearTimers();
          setStalled(false);
          setStatus('error');
          setError(
            'This browser environment cannot run authentication. Disable Desktop Site mode or strict script blockers and retry.'
          );
        },
        'error-callback': (code?: string) => {
          clearTimers();
          setStalled(false);
          setStatus('error');
          setError(`Authentication error${code ? ` (${code})` : ''}. Please retry.`);
        },
        'expired-callback': () => {
          clearTimers();
          setStalled(false);
          setStatus('error');
          setError('Authentication expired. Please verify again.');
        },
        'timeout-callback': () => {
          clearTimers();
          setStalled(false);
          setStatus('error');
          setError('Authentication timed out. Please retry.');
        },
      });
      widgetIdRef.current = wid;
    } catch (err: any) {
      window.clearTimeout(timeoutId);
      clearTimers();
      if (timedOut) {
        setStatus('error');
        setError('Authentication request timed out. Please check your connection and retry.');
      } else if (err?.name !== 'AbortError') {
        setStatus('error');
        setError(err?.message || 'Unable to load authentication.');
      }
    }
  }, [clearTimers, removeWidget, scope, verifyWithServer]);

  useEffect(() => {
    if (!isOpen) {
      clearTimers();
      abortRef.current?.abort();
      removeWidget();
      return;
    }
    setHoneypot('');
    void initAuth();
    return () => {
      clearTimers();
      abortRef.current?.abort();
      removeWidget();
    };
  }, [clearTimers, initAuth, isOpen, removeWidget]);

  const modalContent = (
    <AnimatePresence>
      {isOpen && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15 }}
          className="fixed inset-0 z-[2147483647] flex items-center justify-center p-2.5 sm:p-4 bg-black/90"
          onClick={onClose}
        >
          <div
            className="w-full max-w-md bg-[#0b1411] border border-valo-green/45 p-4 sm:p-7 relative shadow-[0_0_50px_rgba(22,255,141,0.16)]"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={onClose}
              aria-label="Close authentication modal"
              className="absolute top-3 right-3 p-2 text-white/60 hover:text-white hover:bg-valo-red/80 transition-colors touch-manipulation"
            >
              <X size={18} />
            </button>

            <div className="mb-4 sm:mb-5 pr-8">
              <div className="inline-flex items-center gap-2 font-mono text-[10px] tracking-[0.22em] uppercase text-valo-green mb-2">
                <ShieldCheck size={14} />
                <span>// AUTHENTICATION</span>
              </div>
              <h3 className="text-xl sm:text-2xl font-display font-bold uppercase tracking-tight text-white">
                Authentication Required
              </h3>
              <p className="text-xs text-gray-400 mt-1.5 leading-relaxed">
                Complete authentication before accessing the form. Issues a 30-minute session token that automatically terminates when you leave the site.
              </p>
            </div>

            {/* Honeypot trap field */}
            <div
              aria-hidden="true"
              style={{
                position: 'absolute',
                left: '-9999px',
                width: '1px',
                height: '1px',
                overflow: 'hidden',
                opacity: 0,
                pointerEvents: 'none',
              }}
            >
              <label htmlFor="gc-auth-hp">Leave blank</label>
              <input
                id="gc-auth-hp"
                name="website"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
              />
            </div>

            {/* Unclipped, untransformed host box so Android Chrome composites the verification iframe cleanly */}
            <div
              className={`p-2 sm:p-3 border border-white/15 bg-[#08100d] ${
                widgetCompact ? 'min-h-[154px]' : 'min-h-[84px]'
              } flex flex-col items-center justify-center relative`}
            >
              {(status === 'loading' || status === 'ready') && (
                <div className="absolute inset-0 z-0 flex items-center justify-center gap-2 font-mono text-xs uppercase tracking-wider text-valo-green pointer-events-none">
                  <Loader2 size={16} className="animate-spin" />
                  <span>Loading authentication...</span>
                </div>
              )}

              <div
                ref={containerRef}
                className={`relative z-10 w-full flex justify-center ${
                  widgetCompact ? 'min-h-[140px]' : 'min-h-[65px]'
                }`}
              />

              {status === 'verifying' && (
                <div className="absolute inset-0 z-20 bg-[#08100d]/95 flex items-center justify-center gap-2 font-mono text-xs uppercase tracking-wider text-valo-green">
                  <Loader2 size={16} className="animate-spin" />
                  <span>Issuing 30-minute session token...</span>
                </div>
              )}

              {status === 'verified' && (
                <div className="absolute inset-0 z-20 bg-[#08100d]/95 flex items-center justify-center gap-2 font-mono text-xs uppercase tracking-wider text-valo-green">
                  <Check size={16} strokeWidth={3} />
                  <span>Authenticated! Opening form...</span>
                </div>
              )}
            </div>

            {stalled && !error && (status === 'loading' || status === 'ready') && (
              <div className="mt-3 px-3 py-2.5 border border-amber-400/40 bg-amber-400/10 text-amber-200 font-mono text-[11px] flex items-start justify-between gap-2">
                <span>
                  Taking longer than expected on mobile? Turn off Chrome &ldquo;Desktop site&rdquo;, VPN, or Private DNS/ad-blocker, then reload.
                </span>
                <button
                  type="button"
                  onClick={() => void initAuth()}
                  className="inline-flex items-center gap-1 text-white hover:text-valo-green underline shrink-0 cursor-pointer"
                >
                  <RefreshCw size={11} />
                  <span>Reload</span>
                </button>
              </div>
            )}

            {error && (
              <div className="mt-4 px-3 py-2.5 border border-valo-red/50 bg-valo-red/10 text-valo-red font-mono text-[11px] flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <ShieldAlert size={15} className="shrink-0 mt-0.5" />
                  <span>{error}</span>
                </div>
                <button
                  type="button"
                  onClick={() => void initAuth()}
                  className="inline-flex items-center gap-1 text-white/80 hover:text-white underline shrink-0 cursor-pointer"
                >
                  <RefreshCw size={11} />
                  <span>Retry</span>
                </button>
              </div>
            )}

            <div className="mt-4 pt-3 border-t border-white/10 flex items-center justify-between font-mono text-[9px] uppercase tracking-widest text-white/35">
              <span>Session Authentication</span>
              <span>Auto-Terminates On Exit</span>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );

  if (typeof document === 'undefined') return modalContent;
  return createPortal(modalContent, document.body);
};
