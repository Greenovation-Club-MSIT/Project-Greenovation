import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import fs from 'fs';
import {defineConfig, loadEnv, Plugin} from 'vite';

function galleryAutoLoaderPlugin(): Plugin {
  const virtualModuleId = 'virtual:gallery-images';
  const resolvedVirtualModuleId = '\0' + virtualModuleId;

  function getGalleryImages(): string[] {
    const jsonPath = path.resolve(__dirname, 'public/data/gallery.json');
    if (fs.existsSync(jsonPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(jsonPath, 'utf-8'));
        if (Array.isArray(parsed)) {
          return parsed.map((item) => (typeof item === 'string' ? item : item?.image)).filter(Boolean);
        }
      } catch {
        // Fall back to directory scan if gallery.json is malformed
      }
    }
    const galleryDir = path.resolve(__dirname, 'public/images/gallery');
    if (!fs.existsSync(galleryDir)) return [];
    const validExts = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif', '.svg', '.avif']);
    const files = fs.readdirSync(galleryDir);
    return files
      .filter(file => {
        const ext = path.extname(file).toLowerCase();
        return validExts.has(ext);
      })
      .map(file => `/images/gallery/${file}`);
  }

  function syncGalleryJson() {
    try {
      const dataDir = path.resolve(__dirname, 'public/data');
      const jsonPath = path.resolve(dataDir, 'gallery.json');
      // Only bootstrap gallery.json if missing so CMS edits are never overwritten
      if (fs.existsSync(jsonPath)) return;
      const images = getGalleryImages();
      if (!fs.existsSync(dataDir)) {
        fs.mkdirSync(dataDir, { recursive: true });
      }
      fs.writeFileSync(jsonPath, JSON.stringify(images, null, 2), 'utf-8');
    } catch (e) {
      console.error('[gallery-autoloader] Error syncing gallery.json:', e);
    }
  }

  return {
    name: 'vite-plugin-gallery-autoloader',
    buildStart() {
      syncGalleryJson();
    },
    configureServer(server) {
      syncGalleryJson();
      const galleryDir = path.resolve(__dirname, 'public/images/gallery');
      server.watcher.add(galleryDir);
      server.watcher.on('all', (_event, filePath) => {
        if (filePath && filePath.includes(path.normalize('public/images/gallery'))) {
          syncGalleryJson();
          const mod = server.moduleGraph.getModuleById(resolvedVirtualModuleId);
          if (mod) {
            server.moduleGraph.invalidateModule(mod);
            server.ws.send({ type: 'full-reload' });
          }
        }
      });
    },
    resolveId(id) {
      if (id === virtualModuleId) {
        return resolvedVirtualModuleId;
      }
    },
    load(id) {
      if (id === resolvedVirtualModuleId) {
        const images = getGalleryImages();
        return `export default ${JSON.stringify(images)};`;
      }
    }
  };
}

function escapeHtmlAttr(value: string): string {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function seoStaticPreRenderPlugin(): Plugin {
  const SITE_URL = 'https://greenovationclubmsit.pages.dev';
  const OG_IMAGE = `${SITE_URL}/assets/og-image.png`;
  const ROUTES = [
    {
      path: '/',
      title: 'Greenovation Club MSIT | Eco-Innovation Club Kolkata',
      description:
        'Official sustainability and green tech club at Meghnad Saha Institute of Technology, Kolkata. Explore campus eco-drives, clean air initiatives, and events.',
      keywords:
        'Greenovation Club MSIT, Greenovation MSIT, Meghnad Saha Institute of Technology sustainability club, MSIT Kolkata eco club, green tech club Kolkata',
      priority: '1.0',
      changefreq: 'weekly',
    },
    {
      path: '/events',
      title: 'Events & Workshops | Greenovation Club MSIT Kolkata',
      description:
        'Discover sustainability events, clean air campus initiatives, eco-festivals, and green tech workshops hosted by Greenovation Club at MSIT Kolkata.',
      keywords:
        'Greenovation Club MSIT events, MSIT Kolkata eco club workshops, clean air campus initiatives Kolkata, sustainable engineering MSIT',
      priority: '0.9',
      changefreq: 'weekly',
    },
    {
      path: '/achievements',
      title: 'Achievements & Milestones | Greenovation Club MSIT',
      description:
        'Explore environmental awards, campus sustainability milestones, and student green-tech achievements led by Greenovation Club at MSIT Kolkata.',
      keywords:
        'Greenovation MSIT achievements, environmental innovation student club MSIT, MSIT Kolkata eco club awards, sustainability milestones',
      priority: '0.8',
      changefreq: 'monthly',
    },
    {
      path: '/members',
      title: 'Team & Faculty Members | Greenovation Club MSIT',
      description:
        'Meet the faculty advisors, founding leads, core executives, and alumni driving environmental innovation at Greenovation Club, MSIT Kolkata campus.',
      keywords:
        'Greenovation Club MSIT members, MSIT Kolkata eco club team, Meghnad Saha Institute of Technology sustainability club leads',
      priority: '0.8',
      changefreq: 'monthly',
    },
    {
      path: '/gallery',
      title: 'Media Gallery & Publications | Greenovation MSIT',
      description:
        'Browse photos, annual sustainability reports, and eco-innovation magazines published by Greenovation Club at Meghnad Saha Institute of Technology.',
      keywords:
        'Greenovation MSIT gallery, eco club magazine MSIT Kolkata, sustainability annual report Meghnad Saha Institute of Technology',
      priority: '0.8',
      changefreq: 'monthly',
    },
    {
      path: '/register',
      title: 'Join Greenovation Club | MSIT Kolkata Registration',
      description:
        'Apply to join Greenovation Club MSIT and collaborate on sustainable engineering, green tech projects, and clean air campus initiatives in Kolkata.',
      keywords:
        'join Greenovation Club MSIT, MSIT Kolkata eco club registration, green tech club Kolkata membership, environmental innovation student club MSIT',
      priority: '0.9',
      changefreq: 'weekly',
    },
    {
      path: '/contact',
      title: 'Contact Greenovation Club | MSIT Kolkata Eco Club',
      description:
        'Connect with Greenovation Club at Meghnad Saha Institute of Technology, Anandapur, Kolkata. Reach us via email, LinkedIn, Instagram, or YouTube.',
      keywords:
        'contact Greenovation Club MSIT, MSIT Kolkata sustainability club email, Meghnad Saha Institute of Technology eco club address',
      priority: '0.7',
      changefreq: 'monthly',
    },
  ];

  const readJson = (fileName: string) => {
    try {
      const p = path.resolve(__dirname, 'public/data', fileName);
      if (!fs.existsSync(p)) return null;
      return JSON.parse(fs.readFileSync(p, 'utf-8'));
    } catch {
      return null;
    }
  };

  const toMs = (t: number) => (t < 10_000_000_000 ? t * 1000 : t);

  return {
    name: 'vite-plugin-seo-prerender',
    closeBundle() {
      const distDir = path.resolve(__dirname, 'dist');
      const indexHtmlPath = path.join(distDir, 'index.html');
      if (!fs.existsSync(indexHtmlPath)) return;

      const template = fs.readFileSync(indexHtmlPath, 'utf-8');
      const today = new Date().toISOString().slice(0, 10);
      const eventsData = readJson('events.json');
      const events = Array.isArray(eventsData) ? eventsData : (Array.isArray(eventsData?.events) ? eventsData.events : []);
      const achievements = Array.isArray(readJson('achievements.json')) ? readJson('achievements.json') : [];
      const members = Array.isArray(readJson('members.json')) ? readJson('members.json') : [];
      const magazines = Array.isArray(readJson('magazines.json')) ? readJson('magazines.json') : [];
      const gallery = Array.isArray(readJson('gallery.json')) ? readJson('gallery.json') : [];
      const siteConfig = readJson('site_config.json') || {};
      const contact = siteConfig.contact || {};
      const recruitment = siteConfig.recruitment || {};

      // Build Event JSON-LD for /events
      const eventsJsonLd = events.length
        ? JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            name: 'Greenovation Club MSIT Events & Workshops',
            itemListElement: events.map((ev: any, idx: number) => ({
              '@type': 'ListItem',
              position: idx + 1,
              item: {
                '@type': 'Event',
                name: ev.title,
                description: ev.description || ev.longDescription || '',
                url: `${SITE_URL}/events`,
                startDate: ev.startTime ? new Date(toMs(ev.startTime)).toISOString() : undefined,
                endDate: ev.endTime ? new Date(toMs(ev.endTime)).toISOString() : undefined,
                eventStatus: 'https://schema.org/EventScheduled',
                eventAttendanceMode: 'https://schema.org/OfflineEventAttendanceMode',
                location: {
                  '@type': 'Place',
                  name: ev.location || 'Meghnad Saha Institute of Technology, Kolkata',
                  address: {
                    '@type': 'PostalAddress',
                    streetAddress: 'Behind Urbana Complex, Near Ruby General Hospital, Anandapur Rd, Uchhepota',
                    addressLocality: 'Kolkata',
                    addressRegion: 'West Bengal',
                    postalCode: '700150',
                    addressCountry: 'IN',
                  },
                },
                image: ev.image
                  ? String(ev.image).startsWith('http')
                    ? ev.image
                    : `${SITE_URL}${String(ev.image).startsWith('/') ? '' : '/'}${ev.image}`
                  : OG_IMAGE,
                organizer: {
                  '@type': 'Organization',
                  name: 'Greenovation Club MSIT',
                  url: `${SITE_URL}/`,
                },
              },
            })),
          })
        : '';

      const navHtml = `<nav aria-label="Primary Navigation"><a href="/">Home</a> · <a href="/events">Events</a> · <a href="/achievements">Achievements</a> · <a href="/members">Members</a> · <a href="/gallery">Gallery</a> · <a href="/register">Register</a> · <a href="/contact">Contact</a></nav>`;

      const fallbackForRoute = (routePath: string): string => {
        if (routePath === '/events') {
          const items = events
            .map(
              (ev: any) =>
                `<article><h2>${escapeHtmlAttr(ev.title)}</h2><p>${escapeHtmlAttr(ev.description || '')}</p><p>${escapeHtmlAttr(ev.location || 'MSIT Campus, Kolkata')}</p></article>`
            )
            .join('');
          return `<header>${navHtml}</header><main><h1>Active Missions — Events &amp; Workshops</h1><p>Sustainability events, clean air campus initiatives, and green tech workshops by Greenovation Club at Meghnad Saha Institute of Technology, Kolkata.</p>${items}</main>`;
        }
        if (routePath === '/achievements') {
          const items = achievements
            .map(
              (a: any) =>
                `<article><h2>${escapeHtmlAttr(a.title)}</h2><p>${escapeHtmlAttr(a.description || '')}</p></article>`
            )
            .join('');
          return `<header>${navHtml}</header><main><h1>Sector Records — Achievements &amp; Milestones</h1><p>Environmental awards and sustainability milestones by Greenovation Club MSIT.</p>${items}</main>`;
        }
        if (routePath === '/members') {
          const items = members
            .slice(0, 60)
            .map((m: any) => `<li>${escapeHtmlAttr(m.name)}${m.role ? ` — ${escapeHtmlAttr(m.role)}` : ''}</li>`)
            .join('');
          return `<header>${navHtml}</header><main><h1>The Vanguard — Team &amp; Faculty Members</h1><p>Faculty advisors, founders, core team, and alumni of Greenovation Club at MSIT Kolkata.</p><ul>${items}</ul></main>`;
        }
        if (routePath === '/gallery') {
          const items = magazines
            .map(
              (mg: any) =>
                `<article><h2>${escapeHtmlAttr(mg.title)}</h2><p>${escapeHtmlAttr(mg.description || '')}</p></article>`
            )
            .join('');
          const photoCount = gallery.length;
          return `<header>${navHtml}</header><main><h1>Publications &amp; Visual Archive</h1><p>Explore sustainability annual reports, student-authored eco-innovation magazines, and ${photoCount > 0 ? `${photoCount} curated ` : ''}photographs documenting campus eco-drives, tree plantation initiatives, waste-to-wonder exhibitions, and environmental workshops by Greenovation Club at Meghnad Saha Institute of Technology, Kolkata.</p><section><h2>Magazines &amp; Reports</h2>${items}</section><section><h2>Campus Photo Archive</h2><p>Highlights from Prakriti, Clean Air Initiative, Handicrafts Using Waste Materials, Eco Conscious Fest, Innovate 2.0, and club orientation sessions at MSIT Kolkata.</p></section></main>`;
        }
        if (routePath === '/register') {
          const statusLine = recruitment.isOpen
            ? 'Applications are currently open for MSIT students.'
            : (recruitment.notice || 'Recruitment window is currently closed. Check back for our next intake cycle.');
          return `<header>${navHtml}</header><main><h1>Personnel Intake — Join Greenovation Club MSIT</h1><p>Apply to join Greenovation Club at Meghnad Saha Institute of Technology, Kolkata and collaborate with fellow students on sustainable engineering, eco-innovation, and green-tech initiatives.</p><section><h2>Intake Status</h2><p>${escapeHtmlAttr(statusLine)}</p></section><section><h2>Core Focus Domains</h2><ul><li>Renewable Energy &amp; Green Technology R&amp;D</li><li>Waste Management &amp; Upcycling Initiatives</li><li>Urban Farming &amp; Campus Biodiversity</li><li>Clean Air Awareness, Policy &amp; Community Outreach</li></ul></section></main>`;
        }
        if (routePath === '/contact') {
          const socialLinks = [
            contact.linkedin ? `<a href="${escapeHtmlAttr(contact.linkedin)}">LinkedIn</a>` : '',
            contact.instagram ? `<a href="${escapeHtmlAttr(contact.instagram)}">Instagram</a>` : '',
            contact.youtube ? `<a href="${escapeHtmlAttr(contact.youtube)}">YouTube</a>` : '',
          ]
            .filter(Boolean)
            .join(' · ');
          const email = escapeHtmlAttr(contact.email || 'greenovationclub@msit.edu.in');
          const loc = escapeHtmlAttr(
            contact.location ||
              'Meghnad Saha Institute of Technology, Behind Urbana Complex, Near Ruby General Hospital, Anandapur Rd, Uchhepota, Kolkata, West Bengal 700150'
          );
          return `<header>${navHtml}</header><main><h1>Comms Relay — Contact Greenovation Club MSIT</h1><p>Connect with Greenovation Club — the official sustainability, eco-innovation, and green-tech student club at Meghnad Saha Institute of Technology (MSIT), Kolkata.</p><section><h2>Base Coordinates</h2><p><strong>HQ Address:</strong> ${loc}</p><p><strong>Email:</strong> <a href="mailto:${email}">${email}</a></p></section>${socialLinks ? `<section><h2>Official Channels</h2><p>${socialLinks}</p></section>` : ''}</main>`;
        }
        // Home
        const facultyNames = members
          .filter((m: any) => m.category === 'faculty' && m.name)
          .map((m: any) => `<li>${escapeHtmlAttr(m.name)}${m.role ? ` — ${escapeHtmlAttr(m.role)}` : ''}</li>`)
          .join('');
        const founderNames = members
          .filter((m: any) => m.legacy === 'founder' && m.name)
          .map((m: any) => `<li>${escapeHtmlAttr(m.name)}</li>`)
          .join('');
        const homeEmail = escapeHtmlAttr(contact.email || 'greenovationclub@msit.edu.in');
        return `<header>${navHtml}</header><main><h1>Leading the Future of Eco-Action — Greenovation Club MSIT</h1><p>Greenovation Club MSIT is the official sustainability, eco-innovation, and green-tech student club at Meghnad Saha Institute of Technology, Kolkata — blending sustainable engineering with real-world environmental action.</p><section><h2>Rewriting the Eco-System Code</h2><p>The Greenovation Club transforms environmental ideas into tangible community actions. From engineering student-led innovations and sustainable tech prototypes to driving large-scale cleanliness and ecological drives, the club instills a proactive, forward-thinking mindset in its members.</p><p>Through real-world project deployments, collaborative workshops, and purposeful initiatives, students expand their networks, cultivate leadership abilities, and engineer sustainable solutions that contribute to the green progress of the nation.</p></section>${facultyNames ? `<section><h2>Faculty Unit</h2><ul>${facultyNames}</ul></section>` : ''}${founderNames ? `<section><h2>Founding Members</h2><ul>${founderNames}</ul></section>` : ''}</main><footer><p>Greenovation Club MSIT — Meghnad Saha Institute of Technology, Kolkata, West Bengal 700150 · <a href="mailto:${homeEmail}">${homeEmail}</a></p></footer>`;
      };

      const renderRouteHtml = (route: (typeof ROUTES)[number]): string => {
        const canonical = route.path === '/' ? `${SITE_URL}/` : `${SITE_URL}${route.path}`;
        let html = template;
        html = html.replace(/<title>[\s\S]*?<\/title>/i, `<title>${escapeHtmlAttr(route.title)}</title>`);
        html = html.replace(
          /<meta\s+name="description"\s+content="[^"]*"\s*\/?>/i,
          `<meta name="description" content="${escapeHtmlAttr(route.description)}" />`
        );
        html = html.replace(
          /<link\s+rel="canonical"\s+href="[^"]*"\s*\/?>/i,
          `<link rel="canonical" href="${canonical}" />`
        );
        html = html.replace(
          /<meta\s+property="og:title"\s+content="[^"]*"\s*\/?>/i,
          `<meta property="og:title" content="${escapeHtmlAttr(route.title)}" />`
        );
        html = html.replace(
          /<meta\s+property="og:description"\s+content="[^"]*"\s*\/?>/i,
          `<meta property="og:description" content="${escapeHtmlAttr(route.description)}" />`
        );
        html = html.replace(
          /<meta\s+property="og:url"\s+content="[^"]*"\s*\/?>/i,
          `<meta property="og:url" content="${canonical}" />`
        );
        html = html.replace(
          /<meta\s+name="twitter:title"\s+content="[^"]*"\s*\/?>/i,
          `<meta name="twitter:title" content="${escapeHtmlAttr(route.title)}" />`
        );
        html = html.replace(
          /<meta\s+name="twitter:description"\s+content="[^"]*"\s*\/?>/i,
          `<meta name="twitter:description" content="${escapeHtmlAttr(route.description)}" />`
        );
        if (route.path !== '/') {
          const label = route.path.replace(/^\/+/, '').replace(/^\w/, (c) => c.toUpperCase());
          const breadcrumbJsonLd = JSON.stringify({
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
              { '@type': 'ListItem', position: 2, name: label, item: canonical },
            ],
          });
          html = html.replace(
            '</head>',
            `  <script id="gcmsit-breadcrumb-jsonld" type="application/ld+json">${breadcrumbJsonLd}</script>\n  </head>`
          );
        }
        if (route.path === '/events' && eventsJsonLd) {
          html = html.replace(
            '</head>',
            `  <script id="gcmsit-events-jsonld" type="application/ld+json">${eventsJsonLd}</script>\n  </head>`
          );
        }
        // Inject visible, dark-themed semantic HTML inside #root matching Hero framing to avoid hydration layout shift
        const preHtml =
          route.path === '/'
            ? `<div style="min-height:100vh;background:#0f1923;color:#e2e8f0;padding:80px 24px 48px;display:flex;flex-direction:column;justify-content:center;max-width:1280px;margin:0 auto;font-family:Inter,'Inter Fallback',system-ui,sans-serif;line-height:1.6;">${fallbackForRoute(route.path)}</div>`
            : `<div style="min-height:100vh;background:#0f1923;color:#e2e8f0;padding:96px 24px 48px;max-width:1280px;margin:0 auto;font-family:Inter,'Inter Fallback',system-ui,sans-serif;line-height:1.6;">${fallbackForRoute(route.path)}</div>`;
        html = html.replace('<div id="root"></div>', `<div id="root">${preHtml}</div>`);
        return html;
      };

      for (const route of ROUTES) {
        const rendered = renderRouteHtml(route);
        if (route.path === '/') {
          fs.writeFileSync(indexHtmlPath, rendered, 'utf-8');
        } else {
          // Emit <route>.html (NOT <route>/index.html) so Cloudflare Pages serves /events with HTTP 200
          // instead of 308-redirecting to /events/ and creating a canonical <-> redirect loop.
          const slug = route.path.replace(/^\/+|\/+$/g, '');
          fs.writeFileSync(path.join(distDir, `${slug}.html`), rendered, 'utf-8');
        }
      }

      // Generate sitemap.xml in both dist/ and public/
      const sitemapXml = [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">',
        ...ROUTES.map((r) => {
          const loc = r.path === '/' ? `${SITE_URL}/` : `${SITE_URL}${r.path}`;
          return [
            '  <url>',
            `    <loc>${loc}</loc>`,
            `    <lastmod>${today}</lastmod>`,
            `    <changefreq>${r.changefreq}</changefreq>`,
            `    <priority>${r.priority}</priority>`,
            '  </url>',
          ].join('\n');
        }),
        '</urlset>',
        '',
      ].join('\n');

      fs.writeFileSync(path.join(distDir, 'sitemap.xml'), sitemapXml, 'utf-8');
      fs.writeFileSync(path.resolve(__dirname, 'public/sitemap.xml'), sitemapXml, 'utf-8');
      console.log(`[seo-prerender] Generated ${ROUTES.length} pre-rendered HTML routes + sitemap.xml`);
    },
  };
}

export default defineConfig(({mode}) => {
  const env = loadEnv(mode, '.', '');
  return {
    plugins: [galleryAutoLoaderPlugin(), seoStaticPreRenderPlugin(), react(), tailwindcss()],
    define: {
      'process.env.GEMINI_API_KEY': JSON.stringify(env.GEMINI_API_KEY),
    },
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      proxy: {
        '/api': {
          target: 'http://localhost:8080',
          changeOrigin: true,
        },
      },
    },
  };
});
