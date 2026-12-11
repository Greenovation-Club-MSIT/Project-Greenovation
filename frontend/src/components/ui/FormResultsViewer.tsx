import React, { useEffect, useState } from 'react';
import { Award, BarChart3, Globe, Loader2, ShieldAlert, Trophy } from 'lucide-react';
import { smartApiFetch } from '../../utils/submissionAuth';
import { CloudImage } from './CloudImage';

const CHART_PALETTE = [
  '#16ff8d',
  '#38bdf8',
  '#facc15',
  '#f472b6',
  '#a78bfa',
  '#fb923c',
  '#34d399',
  '#f87171',
];

interface RankingItem {
  rank: number;
  option: string;
  count: number;
  percentage: number;
  image?: string;
}

interface PublicQuestionResult {
  id: string;
  label: string;
  type: string;
  isChoice: boolean;
  isPoll: boolean;
  image?: string;
  totalVotes: number;
  rankings: RankingItem[];
}

interface PublicResultsPayload {
  scope: string;
  heading: string;
  notice?: string;
  totalResponses: number;
  ended: boolean;
  questions: PublicQuestionResult[];
  countryBreakdown?: { country: string; count: number }[];
}

function buildConicCss(rankings: RankingItem[]): string {
  const total = rankings.reduce((acc, r) => acc + (r.count || 0), 0);
  if (total <= 0) {
    return 'conic-gradient(rgba(255,255,255,0.08) 0deg 360deg)';
  }
  let deg = 0;
  const stops = rankings.map((r, idx) => {
    const span = ((r.count || 0) / total) * 360;
    const start = deg.toFixed(2);
    deg += span;
    const end = deg.toFixed(2);
    const col = CHART_PALETTE[idx % CHART_PALETTE.length];
    return `${col} ${start}deg ${end}deg`;
  });
  return `conic-gradient(${stops.join(', ')})`;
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
        <span>Loading official results...</span>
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
      <div className="flex flex-wrap items-center justify-between gap-4 pb-5 border-b border-white/10">
        <div>
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.25em] text-valo-green mb-1">
            <Trophy size={13} />
            <span>// OFFICIAL POST-EVENT RESULTS</span>
          </span>
          <h3 className="text-2xl md:text-3xl font-display font-bold uppercase tracking-tight text-white">
            {data.heading || fallbackTitle || 'Published Results'}
          </h3>
        </div>
        <div className="px-4 py-2 border border-valo-green/40 bg-valo-green/10 font-mono text-xs uppercase tracking-wider text-valo-green">
          {data.totalResponses} Total {data.totalResponses === 1 ? 'Response' : 'Responses'}
        </div>
      </div>

      {data.countryBreakdown && data.countryBreakdown.length > 0 && (
        <div className="p-4 border border-white/10 bg-[#08100d]">
          <div className="inline-flex items-center gap-2 font-mono text-[10px] uppercase tracking-widest text-white/60 mb-3">
            <Globe size={13} className="text-valo-green" />
            <span>Participation by Country</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {data.countryBreakdown.map((c, idx) => (
              <span
                key={c.country}
                className="px-3 py-1 bg-[#0b1411] border border-white/15 font-mono text-xs text-white"
              >
                <strong style={{ color: CHART_PALETTE[idx % CHART_PALETTE.length] }}>{c.country}</strong>: {c.count}
              </span>
            ))}
          </div>
        </div>
      )}

      {data.questions.length === 0 ? (
        <div className="p-8 border border-white/10 bg-[#08100d] text-center font-mono text-xs text-gray-400">
          This form recorded {data.totalResponses} total submission(s). No public poll questions were included.
        </div>
      ) : (
        <div className="space-y-6">
          {data.questions.map((q) => (
            <div key={q.id} className="p-6 border border-valo-green/25 bg-[#08100d]">
              <div className="flex flex-wrap items-start justify-between gap-3 mb-5">
                <div>
                  <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-widest text-valo-green mb-1">
                    <BarChart3 size={12} />
                    <span>{q.isPoll ? 'Poll Standings' : q.type}</span>
                  </span>
                  <h4 className="text-lg md:text-xl font-display font-bold text-white">{q.label}</h4>
                </div>
                <span className="font-mono text-xs text-white/60">{q.totalVotes} total vote(s)</span>
              </div>

              {q.image && (
                <div className="mb-5">
                  <CloudImage
                    src={q.image}
                    alt={q.label}
                    maxWidth={600}
                    className="max-h-64 w-auto object-contain rounded border border-white/10"
                  />
                </div>
              )}

              <div className="grid md:grid-cols-[176px_1fr] gap-6 items-center">
                <div
                  className="w-40 h-40 rounded-full relative mx-auto border-2 border-white/15 shadow-lg"
                  style={{ background: buildConicCss(q.rankings) }}
                  aria-label={`${q.label} pie chart`}
                >
                  <div className="absolute inset-8 rounded-full bg-[#08100d] flex flex-col items-center justify-center text-center font-mono">
                    <span className="text-xl font-bold text-white">{q.totalVotes}</span>
                    <span className="text-[9px] uppercase tracking-widest text-white/50">Votes</span>
                  </div>
                </div>

                <div className="space-y-3">
                  {q.rankings.map((r, idx) => {
                    const col = CHART_PALETTE[idx % CHART_PALETTE.length];
                    const isWinner = r.rank === 1 && r.count > 0;
                    return (
                      <div key={r.option} className="space-y-1.5">
                        <div className="flex items-center justify-between gap-3 text-sm">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className="font-mono text-xs font-bold shrink-0 inline-flex items-center gap-1"
                              style={{ color: isWinner ? '#facc15' : 'rgba(255,255,255,0.65)' }}
                            >
                              {isWinner && <Award size={13} />}#{r.rank}
                            </span>
                            <span
                              className="w-2.5 h-2.5 rounded-xs shrink-0"
                              style={{ backgroundColor: col }}
                            />
                            {r.image && (
                              <CloudImage
                                src={r.image}
                                alt={r.option}
                                maxWidth={120}
                                className="w-8 h-8 object-cover rounded border border-white/15 shrink-0"
                              />
                            )}
                            <span className={`truncate ${isWinner ? 'font-bold text-white' : 'text-gray-200'}`}>
                              {r.option}
                            </span>
                          </div>
                          <span className="font-mono text-xs text-white shrink-0">
                            {r.count} ({r.percentage}%)
                          </span>
                        </div>
                        <div className="h-2 w-full bg-white/10 overflow-hidden">
                          <div
                            className="h-full transition-all duration-500"
                            style={{ width: `${r.percentage}%`, backgroundColor: col }}
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

