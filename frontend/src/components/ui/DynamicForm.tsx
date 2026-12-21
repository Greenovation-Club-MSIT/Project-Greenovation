import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { motion } from 'motion/react';
import { ArrowLeft, Check, CheckCircle, Lock, RefreshCw, Send, ShieldAlert, ShieldCheck } from 'lucide-react';
import { FormField } from '../../types';
import {
  clearLocalFormSession,
  getStoredFormSession,
  smartApiFetch,
  terminateFormSession,
  useFormSession,
} from '../../utils/submissionAuth';
import { CloudImage } from './CloudImage';
import { HumanAuthModal, preloadAuthScript } from './HumanAuthModal';
import { ValoButton } from './Shared';

interface DynamicFormProps {
  fields: FormField[];
  submitEndpoint: string;
  pollScope: string;
  heading?: string;
  notice?: string;
  disabled?: boolean;
  oneSubmissionPerIp?: boolean;
  blockVpn?: boolean;
  registerLabel?: string;
  submitLabel?: string;
  successTitle?: string;
  successMessage?: string;
  showHeader?: boolean;
  backTo?: string;
  backLabel?: string;
  autoOpenAuth?: boolean;
}

const getMaxSelections = (field: FormField): number | null => {
  if (field.type === 'checkbox') {
    return field.maxSelections && field.maxSelections > 0 ? field.maxSelections : null;
  }
  if (field.type === 'radio' || field.type === 'poll') {
    if (field.maxSelections && field.maxSelections > 0) return field.maxSelections;
    return field.allowMultiple ? null : 1;
  }
  return 1;
};

const VOTE_LOCK_DB = 'gcmsit_vote_locks';
const VOTE_LOCK_STORE = 'locks';

const getBrowserSubmissionKey = (scope: string) =>
  `gcmsit_sub_${scope.replace(/[^a-zA-Z0-9_-]/g, '_')}`;

const readIdbSubmissionMarker = (key: string): Promise<boolean> => {
  return new Promise((resolve) => {
    try {
      if (typeof window === 'undefined' || !('indexedDB' in window)) {
        resolve(false);
        return;
      }
      const req = window.indexedDB.open(VOTE_LOCK_DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(VOTE_LOCK_STORE)) {
          db.createObjectStore(VOTE_LOCK_STORE);
        }
      };
      req.onsuccess = () => {
        try {
          const db = req.result;
          const tx = db.transaction(VOTE_LOCK_STORE, 'readonly');
          const getReq = tx.objectStore(VOTE_LOCK_STORE).get(key);
          getReq.onsuccess = () => {
            db.close();
            resolve(getReq.result === '1');
          };
          getReq.onerror = () => {
            db.close();
            resolve(false);
          };
        } catch {
          resolve(false);
        }
      };
      req.onerror = () => resolve(false);
    } catch {
      resolve(false);
    }
  });
};

const writeIdbSubmissionMarker = (key: string): void => {
  try {
    if (typeof window === 'undefined' || !('indexedDB' in window)) return;
    const req = window.indexedDB.open(VOTE_LOCK_DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(VOTE_LOCK_STORE)) {
        db.createObjectStore(VOTE_LOCK_STORE);
      }
    };
    req.onsuccess = () => {
      try {
        const db = req.result;
        const tx = db.transaction(VOTE_LOCK_STORE, 'readwrite');
        tx.objectStore(VOTE_LOCK_STORE).put('1', key);
        tx.oncomplete = () => db.close();
        tx.onerror = () => db.close();
      } catch {
        // ignore IDB errors
      }
    };
  } catch {
    // ignore IDB errors
  }
};

const hasBrowserSubmissionMarker = (scope: string): boolean => {
  const key = getBrowserSubmissionKey(scope);
  try {
    if (typeof window !== 'undefined' && window.localStorage?.getItem(key) === '1') {
      return true;
    }
  } catch {
    // ignore storage errors
  }
  try {
    if (typeof document !== 'undefined' && document.cookie) {
      return document.cookie.split(';').some((c) => c.trim().startsWith(`${key}=1`));
    }
  } catch {
    // ignore cookie errors
  }
  return false;
};

const hasBrowserSubmissionMarkerAsync = async (scope: string): Promise<boolean> => {
  if (hasBrowserSubmissionMarker(scope)) return true;
  return await readIdbSubmissionMarker(getBrowserSubmissionKey(scope));
};

const markBrowserSubmission = (scope: string): void => {
  const key = getBrowserSubmissionKey(scope);
  try {
    if (typeof window !== 'undefined') {
      window.localStorage?.setItem(key, '1');
    }
  } catch {
    // ignore storage errors
  }
  try {
    if (typeof document !== 'undefined') {
      const securePart = typeof window !== 'undefined' && window.location.protocol === 'https:' ? '; Secure' : '';
      document.cookie = `${key}=1; path=/; max-age=31536000; SameSite=Lax${securePart}`;
    }
  } catch {
    // ignore cookie errors
  }
  writeIdbSubmissionMarker(key);
};

export const DynamicForm: React.FC<DynamicFormProps> = ({
  fields,
  submitEndpoint,
  pollScope,
  heading,
  notice,
  disabled = false,
  oneSubmissionPerIp = false,
  blockVpn = false,
  registerLabel = 'Initialize Registration',
  submitLabel = 'Transmit Application',
  successTitle = 'Registration Transmitted',
  successMessage = 'Your response has been recorded successfully.',
  showHeader = true,
  backTo = '/events',
  backLabel = 'Back to Event',
  autoOpenAuth = false,
}) => {
  const [formState, setFormState] = useState<'idle' | 'submitting' | 'success'>('idle');
  const [submitError, setSubmitError] = useState('');
  const [answers, setAnswers] = useState<Record<string, string | string[]>>({});
  const [honeypot, setHoneypot] = useState('');
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [alreadySubmitted, setAlreadySubmitted] = useState(false);
  const [serverOnePerIp, setServerOnePerIp] = useState(false);
  const [vpnBlockedReason, setVpnBlockedReason] = useState('');
  const [checkingStatus, setCheckingStatus] = useState(false);
  const [statusChecked, setStatusChecked] = useState(false);
  const thankYouRef = useRef<HTMLDivElement | null>(null);
  const autoTriggeredRef = useRef(false);

  useEffect(() => {
    if (formState === 'success' && thankYouRef.current) {
      window.requestAnimationFrame(() => {
        thankYouRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
  }, [formState]);

  const { session } = useFormSession();

  const checkFormSecurityStatus = useCallback(async () => {
    if (disabled || !pollScope) return;
    setCheckingStatus(true);
    try {
      const current = getStoredFormSession();
      const localMarked = await hasBrowserSubmissionMarkerAsync(pollScope);
      if (localMarked && oneSubmissionPerIp) {
        // Re-populate any store (cookie / localStorage / IndexedDB) that was individually cleared
        markBrowserSubmission(pollScope);
      }
      const headers: Record<string, string> = {};
      if (current?.token) {
        headers['X-Submission-Token'] = current.token;
      }
      if (localMarked) {
        headers['X-Vote-Lock'] = '1';
      }
      const tzParam = typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone || '' : '';
      const statusUrl = `/api/form-auth/status?scope=${encodeURIComponent(pollScope)}${
        tzParam ? `&tz=${encodeURIComponent(tzParam)}` : ''
      }`;
      const { res } = await smartApiFetch(
        statusUrl,
        { method: 'GET', headers, credentials: 'same-origin' },
        current?.apiBase
      );
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (!data) return;

      if (current?.token && data.authenticated === false) {
        clearLocalFormSession();
      }
      const st = data.scopeState;
      if (st) {
        const singleIp = Boolean(st.oneSubmissionPerIp || oneSubmissionPerIp);
        setServerOnePerIp(Boolean(st.oneSubmissionPerIp));
        const locked = Boolean(st.alreadySubmitted || (singleIp && localMarked));
        setAlreadySubmitted(locked);
        if (singleIp && (localMarked || st.browserLocked || st.alreadySubmitted)) {
          // Self-heal all 3 client stores when server HttpOnly cookie or IP confirms prior submission
          markBrowserSubmission(pollScope);
        }
        setVpnBlockedReason(st.vpnBlocked ? st.vpnReason || 'VPN / Proxy detected' : '');
      } else if (oneSubmissionPerIp && localMarked) {
        setAlreadySubmitted(true);
      }
    } catch {
      // Backend status optional while rendering; enforced strictly on auth & submit
    } finally {
      setCheckingStatus(false);
      setStatusChecked(true);
    }
  }, [disabled, pollScope]);

  useEffect(() => {
    return () => {
      if (!disabled && getStoredFormSession()) {
        void terminateFormSession('leave');
      }
    };
  }, [disabled]);

  useEffect(() => {
    autoTriggeredRef.current = false;
    setStatusChecked(false);
  }, [pollScope]);

  useEffect(() => {
    void checkFormSecurityStatus();
    if (!disabled) {
      preloadAuthScript();
    }
  }, [checkFormSecurityStatus, disabled]);

  useEffect(() => {
    if (
      !autoOpenAuth ||
      disabled ||
      formState !== 'idle' ||
      !statusChecked ||
      session ||
      alreadySubmitted ||
      vpnBlockedReason ||
      autoTriggeredRef.current
    ) {
      return;
    }
    autoTriggeredRef.current = true;
    setAuthModalOpen(true);
  }, [autoOpenAuth, disabled, formState, statusChecked, session, alreadySubmitted, vpnBlockedReason]);

  const updateAnswer = (key: string, val: string | string[]) => {
    setAnswers((prev) => ({ ...prev, [key]: val }));
  };

  const toggleMultiOption = (
    key: string,
    option: string,
    checked: boolean,
    maxSelections: number | null
  ) => {
    setAnswers((prev) => {
      const current = Array.isArray(prev[key])
        ? (prev[key] as string[])
        : typeof prev[key] === 'string' && prev[key]
          ? [prev[key] as string]
          : [];
      if (checked) {
        if (current.includes(option)) return prev;
        if (maxSelections !== null && current.length >= maxSelections) {
          setSubmitError(`"${key}" allows selecting at most ${maxSelections} option(s).`);
          return prev;
        }
        setSubmitError('');
        return { ...prev, [key]: [...current, option] };
      }
      setSubmitError('');
      return { ...prev, [key]: current.filter((o) => o !== option) };
    });
  };

  const validateFields = (): boolean => {
    for (const f of fields) {
      const val = answers[f.label];
      if (f.type === 'radio' || f.type === 'checkbox' || f.type === 'poll') {
        const selected = Array.isArray(val)
          ? val
          : typeof val === 'string' && val.trim()
            ? [val.trim()]
            : [];
        if (f.required && selected.length === 0) {
          setSubmitError(`Please complete "${f.label}".`);
          return false;
        }
        const maxSel = getMaxSelections(f);
        if (f.exactSelections && maxSel !== null && selected.length !== maxSel) {
          setSubmitError(`"${f.label}" requires selecting exactly ${maxSel} option(s).`);
          return false;
        }
        if (maxSel !== null && selected.length > maxSel) {
          setSubmitError(`"${f.label}" allows selecting at most ${maxSel} option(s).`);
          return false;
        }
      } else if (f.required) {
        const empty = Array.isArray(val) ? val.length === 0 : !String(val || '').trim();
        if (empty) {
          setSubmitError(`Please complete "${f.label}".`);
          return false;
        }
      }
    }
    return true;
  };

  const performSubmit = async (token: string, preferredBase?: string) => {
    setFormState('submitting');
    setSubmitError('');
    const sourceUrl = typeof window !== 'undefined' ? window.location.href : '';
    const browserInfo = typeof navigator !== 'undefined' ? navigator.userAgent : '';
    const tzInfo = typeof Intl !== 'undefined' ? Intl.DateTimeFormat().resolvedOptions().timeZone : '';

    const localLocked = await hasBrowserSubmissionMarkerAsync(pollScope);
    const submitHeaders: Record<string, string> = {
      'Content-Type': 'application/json',
      'X-Submission-Token': token,
    };
    if (localLocked && (oneSubmissionPerIp || serverOnePerIp)) {
      submitHeaders['X-Vote-Lock'] = '1';
      markBrowserSubmission(pollScope);
    }

    const requestInit: RequestInit = {
      method: 'POST',
      credentials: 'same-origin',
      headers: submitHeaders,
      body: JSON.stringify({
        answers,
        sessionToken: token,
        honeypot,
        source: sourceUrl,
        browser: browserInfo,
        timezone: tzInfo,
      }),
    };

    try {
      let res: Response;
      if (submitEndpoint.startsWith('http')) {
        res = await fetch(submitEndpoint, requestInit);
      } else {
        const result = await smartApiFetch(submitEndpoint, requestInit, preferredBase);
        res = result.res;
      }

      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        if (res.status === 401 || err.code === 'AUTH_REQUIRED') {
          clearLocalFormSession();
          setFormState('idle');
          setAuthModalOpen(true);
          return;
        }
        if (err.code === 'VPN_BLOCKED') {
          setVpnBlockedReason(err.detail || err.error || 'VPN / Proxy connection blocked');
        }
        if (err.code === 'DUPLICATE_IP_SUBMISSION') {
          setAlreadySubmitted(true);
          markBrowserSubmission(pollScope);
        }
        throw new Error(err.error || `Submission failed (${res.status})`);
      }

      setFormState('success');
      setAnswers({});
      if (oneSubmissionPerIp || serverOnePerIp) {
        setAlreadySubmitted(true);
        markBrowserSubmission(pollScope);
      }
      // End the active submission session cleanly after submission without reopening the auth gate
      void terminateFormSession('manual');
    } catch (err: any) {
      setFormState('idle');
      setSubmitError(
        err?.message || 'Unable to submit form right now. Please ensure the backend server is reachable.'
      );
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (disabled) return;
    setSubmitError('');

    if (honeypot.trim()) {
      setSubmitError('Automated bot activity blocked.');
      return;
    }

    if (!validateFields()) return;

    const currentSession = getStoredFormSession();
    if (!currentSession) {
      setAuthModalOpen(true);
      return;
    }

    await performSubmit(currentSession.token, currentSession.apiBase);
  };

  const renderField = (field: FormField) => {
    const val = answers[field.label];
    const baseInputClass =
      'w-full bg-valo-dark/50 border border-white/10 px-4 py-3 text-white placeholder:text-white/25 focus:outline-none focus:border-valo-green transition-colors clip-path-valo';

    if (field.type === 'textarea') {
      return (
        <textarea
          rows={4}
          required={Boolean(field.required)}
          placeholder={field.placeholder || ''}
          value={typeof val === 'string' ? val : ''}
          onChange={(e) => updateAnswer(field.label, e.target.value)}
          className={`${baseInputClass} resize-none`}
        />
      );
    }

    if (field.type === 'select') {
      return (
        <select
          required={Boolean(field.required)}
          value={typeof val === 'string' ? val : ''}
          onChange={(e) => updateAnswer(field.label, e.target.value)}
          className={baseInputClass}
        >
          <option value="" className="bg-valo-bg text-gray-400">
            Select an option...
          </option>
          {(field.options || []).map((opt) => (
            <option key={opt} value={opt} className="bg-valo-bg text-white">
              {opt}
            </option>
          ))}
        </select>
      );
    }

    if (field.type === 'radio') {
      const maxSel = getMaxSelections(field);
      const isMulti = maxSel === null || maxSel > 1;
      const selectedList = Array.isArray(val) ? val : typeof val === 'string' && val ? [val] : [];
      const atLimit = isMulti && maxSel !== null && selectedList.length >= maxSel;

      return (
        <div className="flex flex-col gap-3">
          {(field.options || []).map((opt) => {
            const isSelected = isMulti ? selectedList.includes(opt) : val === opt;
            const optionDisabled = isMulti && atLimit && !isSelected;
            const optImg = field.optionImages?.[opt];
            return (
              <label
                key={opt}
                className={`block w-full ${optionDisabled ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer'}`}
              >
                {isMulti ? (
                  <input
                    type="checkbox"
                    checked={isSelected}
                    disabled={optionDisabled}
                    onChange={(e) => toggleMultiOption(field.label, opt, e.target.checked, maxSel)}
                    className="hidden"
                  />
                ) : (
                  <input
                    type="radio"
                    name={`radio_${field.id}`}
                    value={opt}
                    checked={isSelected}
                    onChange={() => updateAnswer(field.label, opt)}
                    className="hidden"
                  />
                )}
                <div
                  className={`border text-xs font-display uppercase tracking-widest transition-all overflow-hidden clip-path-valo ${
                    isSelected
                      ? 'bg-valo-green text-valo-bg border-valo-green'
                      : 'border-white/10 bg-white/5 hover:bg-white/10 text-white'
                  }`}
                >
                  {optImg && (
                    <div className="bg-black/30 p-2">
                      <CloudImage
                        src={optImg}
                        alt={opt}
                        maxWidth={800}
                        className="w-full h-auto max-h-[380px] object-contain mx-auto"
                        referrerPolicy="no-referrer"
                      />
                    </div>
                  )}
                  <div className="px-4 py-3 flex items-center justify-between gap-2">
                    <span>{opt}</span>
                    {isMulti && isSelected && <Check size={14} />}
                  </div>
                </div>
              </label>
            );
          })}
        </div>
      );
    }

    if (field.type === 'checkbox') {
      const maxSel = getMaxSelections(field);
      const selected = Array.isArray(val) ? val : [];
      const atLimit = maxSel !== null && selected.length >= maxSel;

      return (
        <div className="flex flex-col gap-3">
          {(field.options || []).map((opt) => {
            const isSelected = selected.includes(opt);
            const optionDisabled = atLimit && !isSelected;
            const optImg = field.optionImages?.[opt];
            return (
              <label
                key={opt}
                className={`block w-full ${optionDisabled ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer'}`}
              >
                <input
                  type="checkbox"
                  checked={isSelected}
                  disabled={optionDisabled}
                  onChange={(e) => toggleMultiOption(field.label, opt, e.target.checked, maxSel)}
                  className="hidden"
                />
                <div
                  className={`border text-xs font-display uppercase tracking-widest transition-all overflow-hidden clip-path-valo ${
                    isSelected
                      ? 'bg-valo-green text-valo-bg border-valo-green'
                      : 'border-white/10 bg-white/5 hover:bg-white/10 text-white'
                  }`}
                >
                  {optImg && (
                    <div className="bg-black/30 p-2">
                      <CloudImage
                        src={optImg}
                        alt={opt}
                        maxWidth={800}
                        className="w-full h-auto max-h-[380px] object-contain mx-auto"
                        referrerPolicy="no-referrer"
                      />
                    </div>
                  )}
                  <div className="px-4 py-3 flex items-center justify-between gap-2">
                    <span>{opt}</span>
                    {isSelected && <Check size={14} />}
                  </div>
                </div>
              </label>
            );
          })}
        </div>
      );
    }

    if (field.type === 'poll') {
      const maxSel = getMaxSelections(field);
      const isMulti = maxSel === null || maxSel > 1;
      const selectedList = Array.isArray(val) ? val : typeof val === 'string' && val ? [val] : [];
      const atLimit = isMulti && maxSel !== null && selectedList.length >= maxSel;

      return (
        <div className="flex flex-col gap-3">
          {(field.options || []).map((opt) => {
            const isSelected = isMulti ? selectedList.includes(opt) : val === opt;
            const optionDisabled = isMulti && atLimit && !isSelected;
            const optImg = field.optionImages?.[opt];
            return (
              <label
                key={opt}
                className={`block w-full ${optionDisabled ? 'opacity-45 cursor-not-allowed' : 'cursor-pointer'}`}
              >
                {isMulti ? (
                  <input
                    type="checkbox"
                    checked={isSelected}
                    disabled={optionDisabled}
                    onChange={(e) => toggleMultiOption(field.label, opt, e.target.checked, maxSel)}
                    className="hidden"
                  />
                ) : (
                  <input
                    type="radio"
                    name={`poll_${field.id}`}
                    value={opt}
                    checked={isSelected}
                    onChange={() => updateAnswer(field.label, opt)}
                    className="hidden"
                  />
                )}
                <div
                  className={`overflow-hidden border transition-all clip-path-valo ${
                    isSelected
                      ? 'border-valo-green bg-valo-green/15'
                      : 'border-white/10 bg-white/5 hover:border-white/30'
                  }`}
                >
                  {optImg && (
                    <div className="bg-black/30 p-2">
                      <CloudImage
                        src={optImg}
                        alt={opt}
                        maxWidth={800}
                        className="w-full h-auto max-h-[380px] object-contain mx-auto"
                        referrerPolicy="no-referrer"
                      />
                    </div>
                  )}
                  <div className="px-4 py-3 flex items-center gap-3">
                    <span
                      className={`w-4 h-4 ${isMulti ? 'rounded-xs' : 'rounded-full'} border flex items-center justify-center shrink-0 ${
                        isSelected ? 'border-valo-green bg-valo-green text-valo-bg' : 'border-white/40'
                      }`}
                    >
                      {isMulti && isSelected && <Check size={11} strokeWidth={3} />}
                    </span>
                    <span className="font-display text-sm uppercase tracking-wider text-white">{opt}</span>
                  </div>
                </div>
              </label>
            );
          })}
        </div>
      );
    }

    return (
      <input
        type={field.type || 'text'}
        required={Boolean(field.required)}
        placeholder={field.placeholder || ''}
        value={typeof val === 'string' ? val : ''}
        onChange={(e) => updateAnswer(field.label, e.target.value)}
        className={baseInputClass}
      />
    );
  };

  const authModalElement = (
    <HumanAuthModal
      isOpen={authModalOpen}
      scope={pollScope}
      actionLabel="Verify you are human"
      onClose={() => setAuthModalOpen(false)}
      onAuthenticated={() => {
        setAuthModalOpen(false);
        setFormState('idle');
        void checkFormSecurityStatus();
      }}
    />
  );

  if (formState === 'success') {
    const singlePerIp = Boolean(oneSubmissionPerIp || serverOnePerIp || alreadySubmitted);
    return (
      <>
        <motion.div
          ref={thankYouRef}
          initial={{ opacity: 0, scale: 0.9 }}
          animate={{ opacity: 1, scale: 1 }}
          className="text-center py-10 scroll-mt-28"
        >
          <div className="bg-valo-green/20 w-20 h-20 flex items-center justify-center rounded-full mx-auto mb-6 animate-pulse">
            <CheckCircle size={40} className="text-valo-green" />
          </div>
          <h3 className="text-3xl font-display font-bold uppercase tracking-tight mb-3">
            Thank You For Your Submission
          </h3>
          <p className="text-gray-400 mb-6 max-w-md mx-auto text-sm">
            {successMessage}
            {!singlePerIp && ' Would you like to submit another response?'}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-4">
            <Link
              to={backTo}
              onClick={() => void terminateFormSession('leave')}
              className="inline-flex items-center gap-2 px-6 py-3.5 border border-valo-green/50 bg-[#08100d] text-valo-green hover:bg-valo-green/10 font-display font-bold uppercase tracking-widest text-xs clip-path-valo transition-all"
            >
              <ArrowLeft size={15} />
              <span>{backLabel}</span>
            </Link>
            {!singlePerIp && (
              <ValoButton
                type="button"
                onClick={() => setAuthModalOpen(true)}
                data-tooltip="Submit Another Response"
              >
                Submit Another Response
              </ValoButton>
            )}
          </div>
        </motion.div>
        {authModalElement}
      </>
    );
  }

  // Pre-fill gate: authenticate user BEFORE revealing or allowing form fill-up
  if (!disabled && !session) {
    return (
      <>
        <div className="py-4">
          {showHeader && (heading || notice) && (
            <div className="mb-6 pb-5 border-b border-white/10">
              <div className="font-mono text-[10px] tracking-[0.3em] uppercase text-valo-green mb-1">
                // CLEARANCE GATE ACTIVE
              </div>
              {heading && (
                <h3 className="text-2xl md:text-3xl font-display font-bold uppercase tracking-wider text-white">
                  {heading}
                </h3>
              )}
              {notice && <p className="text-gray-400 text-sm mt-2">{notice}</p>}
            </div>
          )}

          {alreadySubmitted && (
            <div className="mb-6 px-4 py-3 border border-amber-400/50 bg-amber-400/10 text-amber-200 font-mono text-xs flex items-start gap-2.5">
              <Lock size={15} className="shrink-0 mt-0.5 text-amber-300" />
              <span>
                A submission from your IP address has already been recorded for this form (1 submission per IP limit active).
              </span>
            </div>
          )}

          {vpnBlockedReason && (
            <div className="mb-6 px-4 py-3 border border-valo-red/50 bg-valo-red/10 text-valo-red font-mono text-xs flex items-center justify-between gap-3 flex-wrap">
              <div className="flex items-start gap-2.5">
                <ShieldAlert size={15} className="shrink-0 mt-0.5" />
                <span>
                  VPN / Proxy / Tor blocked on this form ({vpnBlockedReason}). Disable your VPN and re-check to continue.
                </span>
              </div>
              <button
                type="button"
                onClick={() => void checkFormSecurityStatus()}
                disabled={checkingStatus}
                className="inline-flex items-center gap-1 px-2.5 py-1 border border-valo-red/50 hover:bg-valo-red/20 text-[10px] uppercase tracking-wider cursor-pointer"
              >
                <RefreshCw size={11} className={checkingStatus ? 'animate-spin' : ''} />
                <span>Re-check</span>
              </button>
            </div>
          )}

          <div className="p-6 md:p-8 border border-valo-green/30 bg-valo-dark/40 clip-path-valo text-center">
            <div className="w-14 h-14 mx-auto mb-4 bg-valo-green/15 border border-valo-green/40 flex items-center justify-center clip-path-valo">
              <ShieldCheck size={28} className="text-valo-green" />
            </div>
            <div className="font-mono text-[10px] tracking-[0.28em] uppercase text-valo-green mb-2">
              // AUTHENTICATION REQUIRED
            </div>
            <h4 className="text-xl md:text-2xl font-display font-bold uppercase tracking-tight text-white mb-2">
              Authenticate Before Filling Form
            </h4>
            <p className="text-sm text-gray-400 max-w-md mx-auto mb-6">
              Complete authentication first to access and submit registrations. Your verification automatically terminates when you close the site or go back.
            </p>

            <div className="flex flex-wrap items-center justify-center gap-2 mb-6 font-mono text-[10px] uppercase tracking-wider">
              <span className="px-2.5 py-1 border border-valo-green/30 bg-valo-green/10 text-valo-green">
                Authentication
              </span>
              {oneSubmissionPerIp && (
                <span className="px-2.5 py-1 border border-white/15 text-white/70">1 / IP</span>
              )}
              {blockVpn && (
                <span className="px-2.5 py-1 border border-white/15 text-white/70">VPN Blocked</span>
              )}
            </div>

            <ValoButton
              type="button"
              data-register-cta="true"
              onClick={() => setAuthModalOpen(true)}
              disabled={alreadySubmitted}
            >
              <span>{registerLabel}</span>
              <ShieldCheck size={17} className="ml-1" />
            </ValoButton>
          </div>
        </div>
        {authModalElement}
      </>
    );
  }

  return (
    <>
      <form onSubmit={handleSubmit}>
        {showHeader && (heading || notice) && (
          <div className="mb-8 pb-5 border-b border-white/10">
            {heading && (
              <h3 className="text-2xl md:text-3xl font-display font-bold uppercase tracking-wider text-white">
                {heading}
              </h3>
            )}
            {notice && <p className="text-gray-400 text-sm mt-2">{notice}</p>}
          </div>
        )}

        {/* Hidden honeypot trap */}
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
          <label htmlFor={`hp-${pollScope}`}>Leave this field blank</label>
          <input
            id={`hp-${pollScope}`}
            name="website"
            type="text"
            tabIndex={-1}
            autoComplete="off"
            value={honeypot}
            onChange={(e) => setHoneypot(e.target.value)}
          />
        </div>

        {!disabled && alreadySubmitted && (
          <div className="mb-6 px-4 py-3 border border-amber-400/50 bg-amber-400/10 text-amber-200 font-mono text-xs flex items-start gap-2.5">
            <Lock size={15} className="shrink-0 mt-0.5 text-amber-300" />
            <span>
              A submission from your IP address has already been recorded for this form (1 submission per IP limit active).
            </span>
          </div>
        )}

        {!disabled && vpnBlockedReason && (
          <div className="mb-6 px-4 py-3 border border-valo-red/50 bg-valo-red/10 text-valo-red font-mono text-xs flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-start gap-2.5">
              <ShieldAlert size={15} className="shrink-0 mt-0.5" />
              <span>
                VPN / Proxy / Tor blocked on this form ({vpnBlockedReason}). Disable your VPN and re-check to submit.
              </span>
            </div>
            <button
              type="button"
              onClick={() => void checkFormSecurityStatus()}
              disabled={checkingStatus}
              className="inline-flex items-center gap-1 px-2.5 py-1 border border-valo-red/50 hover:bg-valo-red/20 text-[10px] uppercase tracking-wider cursor-pointer"
            >
              <RefreshCw size={11} className={checkingStatus ? 'animate-spin' : ''} />
              <span>Re-check</span>
            </button>
          </div>
        )}

        <div className="space-y-6 mb-8">
          {fields.map((field) => {
            const isChoiceField = ['radio', 'checkbox', 'poll'].includes(field.type);
            const maxSel = getMaxSelections(field);
            const val = answers[field.label];
            const selectedCount = Array.isArray(val)
              ? val.length
              : typeof val === 'string' && val.trim()
                ? 1
                : 0;

            let limitTag = '';
            if (isChoiceField) {
              if (field.exactSelections && maxSel !== null) {
                limitTag = `CHOOSE EXACTLY ${maxSel} (${selectedCount}/${maxSel})`;
              } else if (maxSel !== null && (maxSel > 1 || field.type === 'checkbox')) {
                limitTag = `CHOOSE UP TO ${maxSel} (${selectedCount}/${maxSel})`;
              } else if (maxSel === null) {
                limitTag = `MULTI-SELECT (${selectedCount} CHOSEN)`;
              } else if (field.type === 'poll' || field.type === 'radio') {
                limitTag = 'CHOOSE 1';
              }
            }

            return (
              <div key={field.id}>
                <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                  <label className="block font-mono text-[10px] uppercase tracking-[0.2em] text-white/50">
                    {field.label} {field.required && <span className="text-valo-red">*</span>}
                  </label>
                  {limitTag && (
                    <span className="font-mono text-[10px] uppercase tracking-wider text-valo-green/85 bg-valo-green/10 border border-valo-green/25 px-2 py-0.5">
                      {limitTag}
                    </span>
                  )}
                </div>
                {field.image && (
                  <div className="mb-3 overflow-hidden border border-white/10 bg-black/30 p-2 clip-path-valo">
                    <CloudImage
                      src={field.image}
                      alt={field.label}
                      maxWidth={1000}
                      className="w-full h-auto max-h-[420px] object-contain mx-auto"
                      referrerPolicy="no-referrer"
                    />
                  </div>
                )}
                {renderField(field)}
              </div>
            );
          })}
        </div>

        {/* Security Telemetry */}
        {!disabled && (
          <div className="mb-6 px-3.5 py-2.5 border border-white/10 bg-white/[0.03] flex flex-wrap items-center justify-between gap-2 font-mono text-[10px] uppercase tracking-wider">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 text-valo-green">
                <ShieldCheck size={13} />
                <span>Authenticated</span>
              </span>
              {oneSubmissionPerIp && (
                <span className="px-2 py-0.5 border border-white/15 text-white/70">1 / IP</span>
              )}
              {blockVpn && (
                <span className="px-2 py-0.5 border border-white/15 text-white/70">VPN Blocked</span>
              )}
            </div>
            <div className="flex items-center gap-2 text-valo-green">
              <span className="w-1.5 h-1.5 rounded-full bg-valo-green animate-pulse" />
              <span>Verified</span>
            </div>
          </div>
        )}

        {submitError && (
          <div className="mb-6 px-4 py-3 border border-valo-red/50 bg-valo-red/10 text-valo-red font-mono text-xs">
            {submitError}
          </div>
        )}

        <ValoButton
          type="submit"
          className="w-full"
          disabled={disabled || formState === 'submitting' || alreadySubmitted}
          data-tooltip={
            disabled
              ? 'Available during active window'
              : alreadySubmitted
                ? '1 submission per IP limit reached'
                : submitLabel
          }
        >
          {formState === 'submitting' ? 'Transmitting...' : submitLabel}
          <Send size={18} className="ml-2" />
        </ValoButton>
      </form>

      {authModalElement}
    </>
  );
};
