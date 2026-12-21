import React, { useEffect, useState } from 'react';
import { Award, Loader2, ShieldAlert, Trophy } from 'lucide-react';
import { smartApiFetch } from '../../utils/submissionAuth';
import { CloudImage } from './CloudImage';

interface RankingItem {
  rank: number;
  option: string;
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
    smartApiFetch(`/api/forms/public-results?scope=${encodeURIComponent(scope)}`, { method: 'GET' })
      .then(async ({ res }) => {
        const json = await res.json().catch(() => ({}));
        if (!active) return;
        if (!res.ok) {
          setError(json.error || 'Results are currently unavailable.');
          setData(null);
          return;
        }
        setData(json as PublicResultsPayload);
      })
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
    <div className="space-y-8 text-left">
      <div className="pb-5 border-b border-white/10">
        <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.25em] text-valo-green mb-1">
          <Trophy size={13} />
          <span>// OFFICIAL FINAL RANKINGS</span>
        </span>
        <h3 className="text-2xl md:text-3xl font-display font-bold uppercase tracking-tight text-white">
          {data.heading || fallbackTitle || 'Published Standings'}
        </h3>
      </div>

      {data.questions.length === 0 ? (
        <div className="p-8 border border-white/10 bg-[#08100d] text-center font-mono text-xs text-gray-400">
          No poll rankings are available for this event.
        </div>
      ) : (
        <div className="space-y-6">
          {data.questions.map((q) => (
            <div key={q.id} className="p-6 border border-valo-green/25 bg-[#08100d]">
              <div className="mb-5">
                <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest text-valo-green mb-1">
                  <Trophy size={12} />
                  <span>{q.isPoll ? 'Final Poll Standings' : 'Final Standings'}</span>
                </span>
                <h4 className="text-lg md:text-xl font-display font-bold text-white">{q.label}</h4>
              </div>

              {q.image && (
                <div className="mb-6 flex justify-center bg-[#050b09] border border-white/10 p-3">
                  <CloudImage
                    src={q.image}
                    alt={q.label}
                    maxWidth={700}
                    className="max-h-72 w-auto object-contain"
                  />
                </div>
              )}

              {(() => {
                const hasAnyImage = q.rankings.some((r) => Boolean(r.image));
                return (
                  <div className="space-y-2.5">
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

                      return (
                        <div
                          key={r.option}
                          className={`grid items-center gap-4 px-4 py-3 border transition-colors ${
                            hasAnyImage
                              ? 'grid-cols-[64px_64px_minmax(0,1fr)] sm:grid-cols-[72px_84px_minmax(0,1fr)]'
                              : 'grid-cols-[64px_minmax(0,1fr)] sm:grid-cols-[72px_minmax(0,1fr)]'
                          } ${rowTone}`}
                        >
                          <div
                            className="flex items-center justify-start gap-1.5 font-mono text-sm sm:text-base font-bold tabular-nums whitespace-nowrap"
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
                            <div className="w-16 h-16 sm:w-[84px] sm:h-[84px] bg-[#050b09] border border-white/15 flex items-center justify-center overflow-hidden p-1 shrink-0">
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
                            {r.rank <= 3 && (
                              <span
                                className="font-mono text-[10px] uppercase tracking-[0.2em] mb-0.5"
                                style={{ color: rankColor }}
                              >
                                {isFirst ? '1st Place' : isSecond ? '2nd Place' : '3rd Place'}
                              </span>
                            )}
                            <span
                              className={`font-display text-sm sm:text-base md:text-lg uppercase tracking-wide leading-snug break-words ${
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
