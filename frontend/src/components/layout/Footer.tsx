import React from 'react';
import { Link } from 'react-router-dom';
import { Leaf, Mail, MapPin, Instagram, Linkedin, ArrowUp, ArrowUpRight, Youtube } from 'lucide-react';
import { useSiteConfig } from '../../utils/siteConfig';

export const Footer: React.FC = () => {
  const { contact } = useSiteConfig();
  const scrollToTop = () => {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <footer id="contact" className="bg-valo-bg pt-24 pb-12 relative overflow-hidden">
      {/* Visual background details */}
      <div aria-hidden="true" className="absolute bottom-0 right-0 p-12 opacity-5 pointer-events-none select-none font-mono text-8xl md:text-[180px] font-bold text-white/10 italic leading-none">
        GREEN
      </div>

      <div className="container mx-auto px-6">
        <div className="grid md:grid-cols-2 lg:grid-cols-3 gap-12 lg:gap-20 mb-20">
          <div className="flex flex-col justify-between h-full">
            <div>
              <div className="flex items-center gap-2 mb-8 group cursor-pointer" onClick={scrollToTop}>
                <div className="w-12 h-12 bg-valo-green flex items-center justify-center clip-path-valo group-hover:rotate-12 transition-transform">
                  <Leaf size={28} className="text-valo-bg" />
                </div>
                <span className="font-display font-bold text-2xl tracking-tighter uppercase">
                  Green<span className="text-valo-green">ovation</span>
                </span>
              </div>
              <p className="text-gray-400 font-sans leading-relaxed mb-8 max-w-md">
                Pioneering the intersection of futuristic innovation and global sustainability.
                Join the movement that defines the next era of eco-conscious leadership.
              </p>
            </div>
            <div className="flex gap-4 mt-auto">
              {[
                { Icon: Youtube, url: contact.youtube, label: 'Greenovation Club MSIT on YouTube' },
                { Icon: Instagram, url: contact.instagram, label: 'Greenovation Club MSIT on Instagram' },
                { Icon: Linkedin, url: contact.linkedin, label: 'Greenovation Club MSIT on LinkedIn' }
              ].filter(({ url }) => Boolean(url)).map(({ Icon, url, label }, i) => (
                <a
                  key={i}
                  href={url}
                  target="_blank"
                  rel="noopener noreferrer"
                  aria-label={label}
                  className="w-10 h-10 border border-white/10 flex items-center justify-center hover:bg-valo-green hover:text-valo-bg hover:border-valo-green transition-all clip-path-valo hover:scale-105"
                >
                  <Icon size={18} aria-hidden="true" />
                </a>
              ))}
            </div>
          </div>

          <div className="flex md:justify-center">
            <div className="text-left">
              <h2 className="text-sm font-mono uppercase tracking-[0.4em] text-white/50 mb-8">Navigation</h2>
              <ul className="space-y-4">
                {[
                  { name: 'Missions', href: '/events'},
                  { name: 'Records', href: '/achievements'},
                  { name: 'Vanguard', href: '/members'},
                  { name: 'Archive', href: '/gallery'},
                  { name: 'Enrollment', href: '/register'},
                ].map((item) => (
                  <li key={item.name}>
                    <Link to={item.href} className="text-white/60 hover:text-valo-green transition-colors font-display font-medium uppercase tracking-widest text-sm inline-block">
                      {item.name}
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          <div className="flex flex-col justify-between h-full">
            <div>
              <h2 className="text-sm font-mono uppercase tracking-[0.4em] text-white/50 mb-8">Base Coordinates</h2>
              <ul className="space-y-6">
                <li className="flex items-start gap-4">
                  <Mail size={18} className="text-valo-green mt-1 shrink-0" />
                  <div>
                    <p className="text-[10px] font-mono text-white/50 uppercase mb-1">Email</p>
                    <a 
                      href={`mailto:${contact.email}`} 
                      target="_blank" 
                      rel="noopener noreferrer" 
                      className="font-sans font-medium text-xs sm:text-sm text-white/90 hover:text-valo-green transition-colors break-all"
                    >
                      {contact.email}
                    </a>
                  </div>
                </li>
                {contact.location && (
                  <li className="flex items-start gap-4">
                    <MapPin size={18} className="text-valo-green mt-1 shrink-0" />
                    <div>
                      <p className="text-[10px] font-mono text-white/50 uppercase mb-1">HQ Address</p>
                      <p className="font-sans font-medium text-xs sm:text-sm text-white/90">
                        {contact.location}
                      </p>
                    </div>
                  </li>
                )}
              </ul>
            </div>
            
            <a
              href="https://www.linkedin.com/in/devayudh-chatterjee-380754333/"
              target="_blank"
              rel="noopener noreferrer"
              className="group inline-flex items-center gap-1.5 text-white/60 hover:text-valo-green transition-colors font-display font-light uppercase tracking-widest text-xs mt-auto pt-6"
            >
              <span>Developed by Devayudh Chatterjee</span>
              <ArrowUpRight size={14} className="transition-transform group-hover:translate-x-0.5 group-hover:-translate-y-0.5" />
            </a>
          </div>
        </div>

        <div className="pt-12 border-t border-white/5 flex flex-col md:flex-row justify-between items-center gap-6">
          <p className="font-mono text-[10px] text-white/20 uppercase tracking-[0.2em]">
            © 2026 Greenovation Club // Designed for the Frontline.
          </p>
          <button
            type="button"
            onClick={scrollToTop}
            aria-label="Scroll back to top"
            className="flex items-center gap-2 group text-[10px] font-mono uppercase tracking-widest text-white/60 hover:text-white transition-colors"
          >
            Terminal Top <ArrowUp size={14} className="group-hover:-translate-y-1 transition-transform" />
          </button>
        </div>
      </div>
    </footer>
  );
};
