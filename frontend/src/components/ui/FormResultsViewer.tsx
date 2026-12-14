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
                <div className="mb-5">
                  <CloudImage
                    src={q.image}
                    alt={q.label}
                    maxWidth={600}
                    className="max-h-64 w-auto object-contain rounded border border-white/10"
                  />
                </div>
              )}

              <div className="space-y-2.5">
                {q.rankings.map((r) => {
                  const isFirst = r.rank === 1;
                  return (
                    <div
                      key={r.option}
                      className={`px-4 py-3 border flex items-center gap-3.5 transition-all ${
                        isFirst
                          ? 'border-amber-400/50 bg-amber-400/10'
                          : 'border-white/10 bg-[#0b1411]'
                      }`}
                    >
                      <span
                        className="font-mono text-sm font-bold shrink-0 inline-flex items-center gap-1.5 min-w-[44px]"
                        style={{ color: isFirst ? '#facc15' : 'var(--valo-green, #16ff8d)' }}
                      >
                        {isFirst && <Award size={15} />}
                        #{r.rank}
                      </span>
                      {r.image && (
                        <CloudImage
                          src={r.image}
                          alt={r.option}
                          maxWidth={140}
                          className="w-10 h-10 object-cover rounded border border-white/15 shrink-0"
                        />
                      )}
                      <span className={`font-display text-sm md:text-base uppercase tracking-wide ${isFirst ? 'font-bold text-white' : 'text-gray-200'}`}>
                        {r.option}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
