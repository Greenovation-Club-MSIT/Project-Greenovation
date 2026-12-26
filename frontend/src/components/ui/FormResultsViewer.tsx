import React, { useEffect, useState } from 'react';
import { Award, Loader2, ShieldAlert, Trophy } from 'lucide-react';
import { smartApiFetch } from '../../utils/submissionAuth';
import { CloudImage } from './CloudImage';

interface RankingItem {
  rank: number;
  option: string;
  count?: number;
  image?: string;
}

interface PublicQuestionResult {
  id: string;
  label: string;
  type: string;
  isChoice: boolean;
  isPoll: boolean;
  image?: string;
  rankings: RankingItem[];
}

interface PublicResultsPayload {
  scope: string;
  heading: string;
  notice?: string;
  ended: boolean;
  questions: PublicQuestionResult[];
}

interface FormResultsViewerProps {
  scope: string;
  fallbackTitle?: string;
}

export const FormResultsViewer: React.FC<FormResultsViewerProps> = ({ scope, fallbackTitle }) => {
  const [data, setData] = useState<PublicResultsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    setLoading(true);
    setError('');

    const loadResults = async () => {
      // 1. Fast path: load static published snapshot from Cloudflare Pages CDN (/data/results.json)
      try {
        const staticRes = await fetch('/data/results.json', { cache: 'no-store' });
        if (staticRes.ok) {
          const allResults = (await staticRes.json().catch(() => null)) as Record<string, PublicResultsPayload> | null;
          const cached = allResults && typeof allResults === 'object' ? allResults[scope] : null;
          if (cached && Array.isArray(cached.questions)) {
            if (!active) return;
            setData(cached);
            return;
          }
        }
      } catch {
        // Static snapshot missing or unreadable — fall back to backend API below
      }

      // 2. Fallback: fetch live published results from backend (e.g., before static publish completes)
      const { res } = await smartApiFetch(`/api/forms/public-results?scope=${encodeURIComponent(scope)}`, { method: 'GET' });
      const json = await res.json().catch(() => ({}));
      if (!active) return;
      if (!res.ok) {
        setError(json.error || 'Results are currently unavailable.');
        setData(null);
        return;
      }
      const payload = json as PublicResultsPayload;
      const missingCounts = payload.questions?.some((q) =>
        q.rankings?.some((r) => typeof r.count !== 'number')
      );
      if (missingCounts) {
        try {
          const { res: cntRes } = await smartApiFetch(
            `/api/polls/results?scope=${encodeURIComponent(scope)}`,
            { method: 'GET' }
          );
          if (cntRes.ok) {
            const cntJson = await cntRes.json().catch(() => null);
            const resultsMap = (cntJson?.results || {}) as Record<string, Record<string, number>>;
            payload.questions = payload.questions.map((q) => {
              const qCounts = resultsMap[q.label] || {};
              return {
                ...q,
                rankings: q.rankings.map((r) => ({
                  ...r,
                  count: typeof r.count === 'number' ? r.count : Number(qCounts[r.option] ?? 0),
                })),
              };
            });
          }
        } catch {
          // Keep rankings visible even if count lookup fails
        }
      }
      if (!active) return;
      setData(payload);
    };

    loadResults()
      .catch(() => {
        if (active) setError('Unable to reach server for published results.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
    };
  }, [scope]);

  if (loading) {
    return (
      <div className="p-10 text-center font-mono text-xs uppercase tracking-widest text-valo-green flex items-center justify-center gap-2">
        <Loader2 size={16} className="animate-spin" />
        <span>Loading official rankings...</span>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="p-8 text-center border border-valo-red/40 bg-valo-red/10 text-valo-red font-mono text-xs flex flex-col items-center gap-2">
        <ShieldAlert size={20} />
        <span>{error || 'No results available.'}</span>
      </div>
    );
  }

  return (
    <div className="space-y-6 sm:space-y-8 text-left min-w-0 overflow-hidden">
      <div className="pb-4 sm:pb-5 border-b border-white/10">
        <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.22em] text-valo-green mb-1">
          <Trophy size={13} className="shrink-0" />
          <span>// OFFICIAL FINAL RANKINGS</span>
        </span>
        <h3 className="text-xl sm:text-2xl md:text-3xl font-display font-bold uppercase tracking-tight text-white break-words">
          {data.heading || fallbackTitle || 'Published Standings'}
        </h3>
      </div>

      {data.questions.length === 0 ? (
        <div className="p-6 sm:p-8 border border-white/10 bg-[#08100d] text-center font-mono text-xs text-gray-400">
          No poll rankings are available for this event.
        </div>
      ) : (
        <div className="space-y-5 sm:space-y-6">
          {data.questions.map((q) => (
            <div key={q.id} className="p-3.5 sm:p-6 border border-valo-green/25 bg-[#08100d] min-w-0">
              <div className="mb-4 sm:mb-5">
                <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest text-valo-green mb-1">
                  <Trophy size={12} className="shrink-0" />
                  <span>{q.isPoll ? 'Final Poll Standings' : 'Final Standings'}</span>
                </span>
                <h4 className="text-base sm:text-lg md:text-xl font-display font-bold text-white break-words">{q.label}</h4>
              </div>

              {q.image && (
                <div className="mb-4 sm:mb-6 flex justify-center bg-[#050b09] border border-white/10 p-2 sm:p-3">
                  <CloudImage
                    src={q.image}
                    alt={q.label}
                    maxWidth={700}
                    className="max-h-56 sm:max-h-72 w-auto max-w-full object-contain"
                  />
                </div>
              )}

              {(() => {
                const hasAnyImage = q.rankings.some((r) => Boolean(r.image));
                const hasCounts = q.rankings.some((r) => typeof r.count === 'number');
                return (
                  <div className="space-y-2.5 sm:space-y-3">
                    {q.rankings.map((r) => {
                      const isFirst = r.rank === 1;
                      const isSecond = r.rank === 2;
                      const isThird = r.rank === 3;
                      const rowTone = isFirst
                        ? 'border-amber-400/60 bg-gradient-to-r from-amber-400/15 via-amber-400/5 to-[#0b1411]'
                        : isSecond
                          ? 'border-slate-300/45 bg-gradient-to-r from-slate-300/10 via-slate-300/[0.03] to-[#0b1411]'
                          : isThird
                            ? 'border-orange-400/45 bg-gradient-to-r from-orange-400/10 via-orange-400/[0.03] to-[#0b1411]'
                            : 'border-white/10 bg-[#0b1411] hover:border-valo-green/35';
                      const rankColor = isFirst
                        ? '#facc15'
                        : isSecond
                          ? '#e2e8f0'
                          : isThird
                            ? '#fb923c'
                            : '#16ff8d';
                      const placeLabel = isFirst ? '1st Place' : isSecond ? '2nd Place' : isThird ? '3rd Place' : '';
                      const desktopGridCols = hasAnyImage
                        ? hasCounts
                          ? 'sm:grid-cols-[72px_84px_minmax(0,1fr)_96px]'
                          : 'sm:grid-cols-[72px_84px_minmax(0,1fr)]'
                        : hasCounts
                          ? 'sm:grid-cols-[72px_minmax(0,1fr)_96px]'
                          : 'sm:grid-cols-[72px_minmax(0,1fr)]';

                      return (
                        <div
                          key={r.option}
                          className={`border transition-colors min-w-0 px-3 py-2.5 sm:px-4 sm:py-3 ${rowTone}`}
                        >
                          {/* Mobile stacked card (< sm): full-width readable title, aligned thumbnail & clear vote badge */}
                          <div className="sm:hidden space-y-2.5 min-w-0">
                            <div className="flex items-center justify-between gap-2 pb-2 border-b border-white/10">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className="inline-flex items-center gap-1 font-mono text-sm font-bold tabular-nums whitespace-nowrap shrink-0"
                                  style={{ color: rankColor }}
                                >
                                  {isFirst ? (
                                    <Trophy size={14} className="shrink-0" />
                                  ) : isSecond || isThird ? (
                                    <Award size={14} className="shrink-0" />
                                  ) : null}
                                  #{r.rank}
                                </span>
                                {placeLabel && (
                                  <span
                                    className="font-mono text-[9px] uppercase tracking-[0.16em] truncate"
                                    style={{ color: rankColor }}
                                  >
                                    {placeLabel}
                                  </span>
                                )}
                              </div>
                              {hasCounts && typeof r.count === 'number' && (
                                <span
                                  className="inline-flex items-baseline gap-1 font-mono px-2 py-0.5 bg-black/40 border border-white/10 shrink-0 whitespace-nowrap"
                                  style={{ color: r.rank <= 3 ? rankColor : '#16ff8d' }}
                                >
                                  <strong className="text-sm font-bold tabular-nums leading-none">{r.count}</strong>
                                  <span className="text-[9px] uppercase tracking-[0.12em] text-white/55">
                                    {r.count === 1 ? 'vote' : 'votes'}
                                  </span>
                                </span>
                              )}
                            </div>

                            <div className="flex items-center gap-3 min-w-0">
                              {hasAnyImage && (
                                <div className="w-16 h-16 bg-[#050b09] border border-white/15 flex items-center justify-center overflow-hidden p-1 shrink-0">
                                  {r.image ? (
                                    <CloudImage
                                      src={r.image}
                                      alt={r.option}
                                      maxWidth={220}
                                      className="w-full h-full object-contain"
                                    />
                                  ) : (
                                    <span className="font-mono text-[9px] uppercase text-white/25">N/A</span>
                                  )}
                                </div>
                              )}
                              <div className="min-w-0 flex-1">
                                <span
                                  className={`block font-display text-sm uppercase tracking-wide leading-snug break-words ${
                                    isFirst
                                      ? 'font-bold text-white'
                                      : isSecond || isThird
                                        ? 'font-semibold text-gray-100'
                                        : 'font-medium text-gray-200'
                                  }`}
                                >
                                  {r.option}
                                </span>
                              </div>
                            </div>
                          </div>

                          {/* Tablet & desktop aligned 4-column grid (>= sm) */}
                          <div className={`hidden sm:grid items-center gap-4 ${desktopGridCols}`}>
                            <div
                              className="flex items-center justify-start gap-1.5 font-mono text-base font-bold tabular-nums whitespace-nowrap"
                              style={{ color: rankColor }}
                            >
                              <span className="w-4 flex items-center justify-center shrink-0">
                                {isFirst ? (
                                  <Trophy size={15} />
                                ) : isSecond || isThird ? (
                                  <Award size={15} />
                                ) : null}
                              </span>
                              <span>#{r.rank}</span>
                            </div>

                            {hasAnyImage && (
                              <div className="w-[84px] h-[84px] bg-[#050b09] border border-white/15 flex items-center justify-center overflow-hidden p-1 shrink-0">
                                {r.image ? (
                                  <CloudImage
                                    src={r.image}
                                    alt={r.option}
                                    maxWidth={220}
                                    className="w-full h-full object-contain"
                                  />
                                ) : (
                                  <span className="font-mono text-[9px] uppercase text-white/25">N/A</span>
                                )}
                              </div>
                            )}

                            <div className="min-w-0 flex flex-col justify-center">
                              {placeLabel && (
                                <span
                                  className="font-mono text-[10px] uppercase tracking-[0.2em] mb-0.5"
                                  style={{ color: rankColor }}
                                >
                                  {placeLabel}
                                </span>
                              )}
                              <span
                                className={`font-display text-base md:text-lg uppercase tracking-wide leading-snug break-words ${
                                  isFirst
                                    ? 'font-bold text-white'
                                    : isSecond || isThird
                                      ? 'font-semibold text-gray-100'
                                      : 'font-medium text-gray-200'
                                }`}
                              >
                                {r.option}
                              </span>
                            </div>

                            {hasCounts && typeof r.count === 'number' && (
                              <div className="flex flex-col items-end justify-center text-right shrink-0 pl-2">
                                <span
                                  className="font-mono text-lg font-bold tabular-nums leading-none"
                                  style={{ color: r.rank <= 3 ? rankColor : '#16ff8d' }}
                                >
                                  {r.count}
                                </span>
                                <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-white/45 mt-1">
                                  {r.count === 1 ? 'vote' : 'votes'}
                                </span>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })()}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
