import React from 'react';
import { SectionHeader } from '../components/ui/Shared';
import { Mail, MapPin, MessageSquare, Linkedin, Instagram, Youtube } from 'lucide-react';
import { useSiteConfig } from '../utils/siteConfig';

export const ContactPage: React.FC = () => {
  const { contact } = useSiteConfig();
  const locationLines = (contact.location || '').split('\n').filter(Boolean);
  const igHandle = contact.instagram?.match(/instagram\.com\/([^/?#]+)/i)?.[1];
  const ytHandle = contact.youtube?.match(/youtube\.com\/(@?[^/?#]+)/i)?.[1];
  return (
    <div className="pt-20 lg:pt-24 min-h-screen pb-24">
      <div className="container mx-auto px-6 max-w-5xl">
        <SectionHeader 
          number="09" 
          title="Comms Relay" 
          subtitle="Contact Us" 
          icon={MessageSquare}
          as="h1"
        />
        
        <div className="grid md:grid-cols-2 gap-12 mt-12">
          <div className="bg-valo-dark/50 p-8 pr-12 md:p-8 clip-path-valo valo-border">
            <h2 className="text-2xl font-display font-bold uppercase tracking-widest text-valo-green mb-8">
              Headquarters
            </h2>
            
            <div className="space-y-6">
              <div className="flex items-start gap-4">
                <MapPin className="text-valo-green shrink-0 mt-1" />
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-widest text-white/50 mb-1">Location</div>
                  <div className="text-white">
                    {locationLines.map((line, idx) => (
                      <React.Fragment key={idx}>
                        {line}
                        {idx < locationLines.length - 1 && <br />}
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              </div>
              
              <div className="flex items-start gap-4">
                <Mail className="text-valo-green shrink-0 mt-1" />
                <div>
                  <div className="font-mono text-[10px] uppercase tracking-widest text-white/50 mb-1">Email Relay</div>
                  <a href={`mailto:${contact.email}`} className="text-white hover:text-valo-green transition-colors break-all">{contact.email}</a>
                </div>
              </div>
            </div>
          </div>
          
          <div className="bg-valo-dark/30 p-8 pr-12 md:p-8 clip-path-valo border border-white/10 relative overflow-hidden flex flex-col justify-between">
             <div className="absolute top-0 right-0 p-4 opacity-5 pointer-events-none select-none font-mono text-[8px] whitespace-pre">
               {`// DIGITAL_RELAYS\nSTATUS: ACTIVE`}
             </div>
             <div>
               <h2 className="text-2xl font-display font-bold uppercase tracking-widest text-valo-green mb-8">
                 Digital Channels
               </h2>
               
               <div className="space-y-6">
                 <div className="flex items-start gap-4">
                   <Linkedin className="text-valo-green shrink-0 mt-1" />
                   <div>
                     <div className="font-mono text-[10px] uppercase tracking-widest text-white/50 mb-1">LinkedIn Network</div>
                     <a 
                       href={contact.linkedin} 
                       target="_blank" 
                       rel="noopener noreferrer" 
                       className="text-white hover:text-valo-green transition-colors font-sans"
                     >
                       Greenovation Club MSIT
                     </a>
                   </div>
                 </div>
                 
                 <div className="flex items-start gap-4">
                   <Instagram className="text-valo-green shrink-0 mt-1" />
                   <div>
                     <div className="font-mono text-[10px] uppercase tracking-widest text-white/50 mb-1">Instagram Broadcast</div>
                     <a 
                       href={contact.instagram} 
                       target="_blank" 
                       rel="noopener noreferrer" 
                       className="text-white hover:text-valo-green transition-colors font-sans"
                     >
                       {igHandle ? `@${igHandle}` : contact.instagram}
                     </a>
                   </div>
                 </div>

                 <div className="flex items-start gap-4">
                   <Youtube className="text-valo-green shrink-0 mt-1" />
                   <div>
                     <div className="font-mono text-[10px] uppercase tracking-widest text-white/50 mb-1">YouTube Transmission</div>
                     <a 
                       href={contact.youtube} 
                       target="_blank" 
                       rel="noopener noreferrer" 
                       className="text-white hover:text-valo-green transition-colors font-sans"
                     >
                       {ytHandle || contact.youtube}
                     </a>
                   </div>
                 </div>
                 
                 <div className="flex items-start gap-4">
                   <MessageSquare className="text-valo-green shrink-0 mt-1" />
                   <div>
                     <div className="font-mono text-[10px] uppercase tracking-widest text-white/50 mb-1">WhatsApp Community</div>
                     <a 
                       href={contact.whatsapp} 
                       target="_blank" 
                       rel="noopener noreferrer" 
                       className="text-white hover:text-valo-green transition-colors font-sans inline-flex items-center gap-1.5"
                     >
                       Greenovation Club, MSIT
                     </a>
                   </div>
                 </div>
               </div>
             </div>
          </div>
        </div>
      </div>
    </div>
  );
};
