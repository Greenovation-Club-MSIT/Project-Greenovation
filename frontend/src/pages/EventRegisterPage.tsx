import React, { useEffect, useState } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { ArrowLeft, Calendar, MapPin } from 'lucide-react';
import { Event } from '../types';
import { fetchCollectionData, getTrustedNowMs } from '../utils/api';
import { shouldAutoScrollOnDirectRegistrationRoute, terminateFormSession } from '../utils/submissionAuth';
import { CloudImage } from '../components/ui/CloudImage';
import { DynamicForm } from '../components/ui/DynamicForm';
import { FormResultsViewer } from '../components/ui/FormResultsViewer';
import { SectionHeader } from '../components/ui/Shared';

const toMilliseconds = (timestamp: number): number =>
  timestamp < 10000000000 ? timestamp * 1000 : timestamp;

export const EventRegisterPage: React.FC = () => {
  const { eventId } = useParams<{ eventId: string }>();
  const { pathname } = useLocation();
  const [event, setEvent] = useState<Event | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setLoading(true);
    fetchCollectionData<Event[] | { events?: Event[] }>('events', '/data/events.json')
      .then((data) => {
        const list = Array.isArray(data) ? data : (Array.isArray(data?.events) ? data.events : []);
        const targetId = decodeURIComponent(eventId || '');
        const found = list.find((e) => e.id === targetId) || null;
        setEvent(found);
      })
      .catch(() => setEvent(null))
      .finally(() => setLoading(false));
  }, [eventId]);

  const isPast = event ? getTrustedNowMs() > toMilliseconds(event.endTime) : false;
  const formAvailable = Boolean(event && event.hasForm && !isPast);
  const showEndedResults = Boolean(event && event.hasForm && isPast && event.formConfig?.showResultsAfterEnd);

  useEffect(() => {
    if (loading || !formAvailable) return;
    if (!shouldAutoScrollOnDirectRegistrationRoute(pathname)) return;
    const tid = window.setTimeout(() => {
      const target = document.querySelector('[data-register-cta="true"]') as HTMLElement | null;
      target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
    return () => window.clearTimeout(tid);
  }, [loading, formAvailable, pathname]);

  return (
    <div className="pt-20 lg:pt-24 min-h-screen pb-24">
      <div className="container mx-auto px-6 max-w-4xl">
        <Link
          to="/events"
          onClick={() => void terminateFormSession('leave')}
          className="inline-flex items-center gap-2 font-mono text-xs uppercase tracking-widest text-valo-green hover:underline mb-8"
        >
          <ArrowLeft size={14} />
          <span>Back to Events</span>
        </Link>

        <SectionHeader
          number="07"
          title={event ? event.title : 'Event Registration'}
          subtitle="Mission Enrollment"
          icon={Calendar}
        />

        {loading ? (
          <div className="bg-[#0b1411] p-12 clip-path-valo valo-border text-center font-mono text-xs uppercase tracking-widest text-valo-green">
            Loading registration protocol...
          </div>
        ) : !event ? (
          <div className="bg-[#0b1411] p-12 clip-path-valo valo-border text-center">
            <h3 className="text-2xl font-display font-bold uppercase text-white mb-3">Event Not Found</h3>
            <p className="text-gray-400 text-sm mb-6">This mission does not exist or has been archived.</p>
            <Link to="/events" className="inline-block px-6 py-3 bg-valo-green text-valo-bg font-display font-bold uppercase tracking-widest text-xs clip-path-valo">
              Browse Events
            </Link>
          </div>
        ) : showEndedResults && event ? (
          <div className="bg-[#0b1411] p-8 md:p-12 clip-path-valo valo-border">
            <FormResultsViewer
              scope={`events:${event.id}`}
              fallbackTitle={event.formConfig?.heading || event.title}
            />
            <div className="mt-8 pt-6 border-t border-white/10 text-center">
              <Link to="/events" className="inline-block px-6 py-3 bg-valo-green text-valo-bg font-display font-bold uppercase tracking-widest text-xs clip-path-valo">
                Return to Events
              </Link>
            </div>
          </div>
        ) : !formAvailable ? (
          <div className="bg-[#0b1411] p-12 clip-path-valo valo-border text-center">
            <h3 className="text-2xl font-display font-bold uppercase text-white mb-3">
              {isPast ? 'Registration Closed' : 'Form Not Configured'}
            </h3>
            <p className="text-gray-400 text-sm mb-6">
              {isPast
                ? 'This mission has already concluded.'
                : 'No registration form has been opened for this event yet.'}
            </p>
            <Link to="/events" className="inline-block px-6 py-3 bg-valo-green text-valo-bg font-display font-bold uppercase tracking-widest text-xs clip-path-valo">
              Return to Events
            </Link>
          </div>
        ) : (
          <div className="bg-[#0b1411] clip-path-valo valo-border overflow-hidden">
            <div className="grid md:grid-cols-[220px_1fr] border-b border-white/10 bg-valo-dark/40">
              <div className="h-44 md:h-auto">
                <CloudImage
                  src={event.image}
                  alt={event.title}
                  maxWidth={700}
                  className="w-full h-full object-cover"
                  referrerPolicy="no-referrer"
                />
              </div>
              <div className="p-6 md:p-8 flex flex-col justify-center">
                <span className="font-mono text-[10px] uppercase tracking-[0.25em] text-valo-green mb-2">
                  // MISSION REGISTRATION
                </span>
                <h2 className="text-2xl md:text-3xl font-display font-bold uppercase tracking-tight text-white mb-2">
                  {event.title}
                </h2>
                <p className="text-sm text-gray-400 mb-3">{event.description}</p>
                <div className="flex items-center gap-2 font-mono text-xs text-white/60">
                  <MapPin size={13} className="text-valo-green" />
                  <span>{event.location}</span>
                </div>
              </div>
            </div>

            <div className="p-8 md:p-12">
              <DynamicForm
                fields={event.formConfig?.formFields || []}
                submitEndpoint={`/api/events/${encodeURIComponent(event.id)}/submit`}
                pollScope={`events:${event.id}`}
                heading={event.formConfig?.heading || `${event.title} Registration`}
                notice={event.formConfig?.notice}
                oneSubmissionPerIp={Boolean(event.formConfig?.oneSubmissionPerIp)}
                blockVpn={Boolean(event.formConfig?.blockVpn)}
                registerLabel={event.registerButtonLabel?.trim() || event.formConfig?.registerButtonLabel?.trim() || 'Initialize Registration'}
                submitLabel={event.formConfig?.submitButtonLabel?.trim() || 'Complete Registration'}
                successTitle="Registration Confirmed"
                successMessage={`Your registration for ${event.title} has been submitted.`}
                autoOpenAuth={true}
              />
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

