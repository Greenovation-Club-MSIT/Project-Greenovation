import React, { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { ExternalLink, ShieldCheck, UserPlus } from 'lucide-react';
import { FormField } from '../../types';
import { useSiteConfig } from '../../utils/siteConfig';
import {
  formatRemainingDuration,
  getStoredFormSession,
  shouldAutoScrollOnDirectRegistrationRoute,
  useFormSession,
} from '../../utils/submissionAuth';
import { DynamicForm } from '../ui/DynamicForm';
import { FormResultsViewer } from '../ui/FormResultsViewer';
import { HumanAuthModal } from '../ui/HumanAuthModal';
import { SectionHeader, ValoButton } from '../ui/Shared';

const FALLBACK_OPEN_FIELDS: FormField[] = [
  { id: 'full_name', label: 'Full Name', type: 'text', required: true, placeholder: 'Enter your full name', options: [] },
  { id: 'email', label: 'Email Address', type: 'email', required: true, placeholder: 'you@example.com', options: [] },
  { id: 'phone', label: 'Phone / WhatsApp Number', type: 'tel', required: true, placeholder: '+91 00000 00000', options: [] },
  { id: 'department', label: 'Department & Year', type: 'text', required: true, placeholder: 'e.g. CSE / 2nd Year', options: [] },
  { id: 'interests', label: 'Primary Domain Interest', type: 'checkbox', required: true, options: ['Renewable Energy', 'Waste Mgmt', 'Urban Farming', 'Policy & Outreach', 'Tech R&D'] },
  { id: 'intent', label: 'Statement of Intent', type: 'textarea', required: true, placeholder: 'Why do you want to join Greenovation?', options: [] },
];

export const RegistrationSection: React.FC = () => {
  const { pathname } = useLocation();
  const { recruitment } = useSiteConfig();
  const { session, remainingSeconds } = useFormSession();
  const [extAuthOpen, setExtAuthOpen] = useState(false);

  const isOpen = Boolean(recruitment.isOpen);
  const showEndedResults = !isOpen && Boolean(recruitment.showResultsAfterEnd);
  const fields = recruitment.formFields && recruitment.formFields.length > 0 ? recruitment.formFields : FALLBACK_OPEN_FIELDS;
  const useExternalOnly = isOpen && Boolean(recruitment.applyLink?.trim());

  useEffect(() => {
    if (!isOpen || !pathname.startsWith('/register')) return;
    if (!shouldAutoScrollOnDirectRegistrationRoute(pathname)) return;
    const tid = window.setTimeout(() => {
      const target = document.querySelector('[data-register-cta="true"]') as HTMLElement | null;
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
    return () => window.clearTimeout(tid);
  }, [isOpen, pathname]);

  const handleExternalClick = (e: React.MouseEvent) => {
    const active = getStoredFormSession();
    if (!active) {
      e.preventDefault();
      setExtAuthOpen(true);
    }
  };

  return (
    <section id="register" className="py-24 relative">
      <div className="container mx-auto px-6 max-w-4xl">
        <SectionHeader
          number="08"
          title="Personnel Intake"
          subtitle="Registration"
          icon={UserPlus}
        />

        <div className="bg-[#0b1411] p-10 md:p-16 clip-path-valo valo-border relative overflow-hidden">
          <div className="absolute top-0 right-0 p-4 opacity-5 pointer-events-none select-none font-mono text-[8px] whitespace-pre">
            {`// PROTOCOL_ENROLLMENT_v4.2\nAUTH_KEY: GREEN_INIT\nLEVEL: ECO_CERTIFIED`}
          </div>

          {!isOpen && !showEndedResults && (
            <div className="absolute inset-0 z-30 pointer-events-none flex flex-col items-center justify-center select-none overflow-hidden">
              <div className="relative z-10 px-8 py-5 border-2 border-valo-green/60 bg-[#0d1210]/90 backdrop-blur-md clip-path-valo shadow-2xl shadow-black/80 flex flex-col items-center text-center max-w-sm mx-4">
                <span className="font-mono text-[10px] md:text-xs tracking-[0.35em] uppercase text-valo-green mb-1 font-bold">
                  {recruitment.badge || '// INTAKE PROTOCOL LOCKED //'}
                </span>
                <span className="text-3xl md:text-5xl font-display font-extrabold uppercase tracking-widest text-white drop-shadow-[0_0_12px_rgba(22,255,141,0.5)]">
                  {recruitment.heading || 'COMING SOON'}
                </span>
                <p className="font-mono text-[11px] text-gray-400 mt-2 uppercase tracking-wider">
                  {recruitment.notice || 'Recruitment window is currently closed.'}
                </p>
              </div>
            </div>
          )}

          {showEndedResults ? (
            <FormResultsViewer
              scope="recruitment"
              fallbackTitle={recruitment.openHeading || recruitment.heading || 'Intake Results'}
            />
          ) : useExternalOnly ? (
            <div className="relative z-20 flex flex-col items-center justify-center text-center py-8">
              <span className="font-mono text-[10px] md:text-xs tracking-[0.35em] uppercase text-valo-green mb-2 font-bold">
                // INTAKE PROTOCOL ACTIVE //
              </span>
              <h3 className="text-3xl md:text-5xl font-display font-extrabold uppercase tracking-widest text-white mb-4">
                {recruitment.openHeading || 'APPLICATIONS OPEN'}
              </h3>
              {recruitment.openNotice && (
                <p className="font-sans text-sm md:text-base text-gray-300 max-w-lg mb-8">
                  {recruitment.openNotice}
                </p>
              )}
              {session ? (
                <div className="flex flex-col items-center gap-3">
                  <div className="inline-flex items-center gap-2 font-mono text-[11px] uppercase tracking-wider text-valo-green">
                    <ShieldCheck size={14} />
                    <span>Verified Session Active ({formatRemainingDuration(remainingSeconds)})</span>
                  </div>
                  <a
                    href={recruitment.applyLink}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-register-cta="true"
                    onClick={handleExternalClick}
                    className="inline-flex items-center gap-2 px-8 py-4 bg-valo-green text-valo-bg font-display font-bold uppercase tracking-widest text-sm clip-path-valo hover:brightness-110 transition-all"
                  >
                    <span>Open Application Form</span>
                    <ExternalLink size={16} />
                  </a>
                </div>
              ) : (
                <ValoButton data-register-cta="true" onClick={() => setExtAuthOpen(true)}>
                  <span>{recruitment.registerButtonLabel?.trim() || 'Initialize Registration'}</span>
                  <ExternalLink size={16} />
                </ValoButton>
              )}

              <HumanAuthModal
                isOpen={extAuthOpen}
                scope="recruitment"
                actionLabel="Verify & Open Application Form"
                onClose={() => setExtAuthOpen(false)}
                onAuthenticated={() => {
                  setExtAuthOpen(false);
                  if (recruitment.applyLink) {
                    window.open(recruitment.applyLink, '_blank', 'noopener,noreferrer');
                  }
                }}
              />
            </div>
          ) : (
            <div className={isOpen ? '' : 'opacity-45 pointer-events-none select-none [filter:grayscale(1)_sepia(0.6)_hue-rotate(90deg)_saturate(2)]'}>
              <DynamicForm
                fields={fields}
                submitEndpoint="/api/recruitment/submit"
                pollScope="recruitment"
                heading={isOpen ? recruitment.openHeading : undefined}
                notice={isOpen ? recruitment.openNotice : undefined}
                oneSubmissionPerIp={Boolean(recruitment.oneSubmissionPerIp)}
                blockVpn={Boolean(recruitment.blockVpn)}
                registerLabel={recruitment.registerButtonLabel?.trim() || 'Initialize Registration'}
                submitLabel={recruitment.submitButtonLabel?.trim() || undefined}
                disabled={!isOpen}
                showHeader={isOpen}
              />
            </div>
          )}
        </div>
      </div>
    </section>
  );
};
