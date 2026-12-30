import React, { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

export const SITE_URL = 'https://greenovationclubmsit.pages.dev';
export const SITE_NAME = 'Greenovation Club MSIT';
export const DEFAULT_OG_IMAGE = `${SITE_URL}/assets/og-image.png`;
export const DEFAULT_OG_IMAGE_ALT =
  'Greenovation Club MSIT — Official Sustainability and Green-Tech Club at Meghnad Saha Institute of Technology, Kolkata';

export interface RouteSeoMeta {
  path: string;
  title: string; // 50-60 chars target
  description: string; // 140-160 chars target
  ogType?: 'website' | 'article';
  robots?: string;
  priority: string;
  changefreq: 'daily' | 'weekly' | 'monthly' | 'yearly';
  keywords: string;
}

export const ROUTE_SEO: Record<string, RouteSeoMeta> = {
  '/': {
    path: '/',
    title: 'Greenovation Club MSIT | Eco-Innovation Club Kolkata',
    description:
      'Official sustainability and green tech club at Meghnad Saha Institute of Technology, Kolkata. Explore campus eco-drives, clean air initiatives, and events.',
    ogType: 'website',
    robots: 'index, follow',
    priority: '1.0',
    changefreq: 'weekly',
    keywords:
      'Greenovation Club MSIT, Greenovation MSIT, Meghnad Saha Institute of Technology sustainability club, MSIT Kolkata eco club, green tech club Kolkata',
  },
  '/events': {
    path: '/events',
    title: 'Events & Workshops | Greenovation Club MSIT Kolkata',
    description:
      'Discover sustainability events, clean air campus initiatives, eco-festivals, and green tech workshops hosted by Greenovation Club at MSIT Kolkata.',
    ogType: 'website',
    robots: 'index, follow',
    priority: '0.9',
    changefreq: 'weekly',
    keywords:
      'Greenovation Club MSIT events, MSIT Kolkata eco club workshops, clean air campus initiatives Kolkata, sustainable engineering MSIT',
  },
  '/achievements': {
    path: '/achievements',
    title: 'Achievements & Milestones | Greenovation Club MSIT',
    description:
      'Explore environmental awards, campus sustainability milestones, and student green-tech achievements led by Greenovation Club at MSIT Kolkata.',
    ogType: 'website',
    robots: 'index, follow',
    priority: '0.8',
    changefreq: 'monthly',
    keywords:
      'Greenovation MSIT achievements, environmental innovation student club MSIT, MSIT Kolkata eco club awards, sustainability milestones',
  },
  '/members': {
    path: '/members',
    title: 'Team & Faculty Members | Greenovation Club MSIT',
    description:
      'Meet the faculty advisors, founding leads, core executives, and alumni driving environmental innovation at Greenovation Club, MSIT Kolkata campus.',
    ogType: 'website',
    robots: 'index, follow',
    priority: '0.8',
    changefreq: 'monthly',
    keywords:
      'Greenovation Club MSIT members, MSIT Kolkata eco club team, Meghnad Saha Institute of Technology sustainability club leads',
  },
  '/gallery': {
    path: '/gallery',
    title: 'Media Gallery & Publications | Greenovation MSIT',
    description:
      'Browse photos, annual sustainability reports, and eco-innovation magazines published by Greenovation Club at Meghnad Saha Institute of Technology.',
    ogType: 'website',
    robots: 'index, follow',
    priority: '0.8',
    changefreq: 'monthly',
    keywords:
      'Greenovation MSIT gallery, eco club magazine MSIT Kolkata, sustainability annual report Meghnad Saha Institute of Technology',
  },
  '/register': {
    path: '/register',
    title: 'Join Greenovation Club | MSIT Kolkata Registration',
    description:
      'Apply to join Greenovation Club MSIT and collaborate on sustainable engineering, green tech projects, and clean air campus initiatives in Kolkata.',
    ogType: 'website',
    robots: 'index, follow',
    priority: '0.9',
    changefreq: 'weekly',
    keywords:
      'join Greenovation Club MSIT, MSIT Kolkata eco club registration, green tech club Kolkata membership, environmental innovation student club MSIT',
  },
  '/contact': {
    path: '/contact',
    title: 'Contact Greenovation Club | MSIT Kolkata Eco Club',
    description:
      'Connect with Greenovation Club at Meghnad Saha Institute of Technology, Anandapur, Kolkata. Reach us via email, LinkedIn, Instagram, or YouTube.',
    ogType: 'website',
    robots: 'index, follow',
    priority: '0.7',
    changefreq: 'monthly',
    keywords:
      'contact Greenovation Club MSIT, MSIT Kolkata sustainability club email, Meghnad Saha Institute of Technology eco club address',
  },
};

export const PUBLIC_ROUTES: RouteSeoMeta[] = Object.values(ROUTE_SEO);

function upsertMeta(selector: string, attrs: Record<string, string>, content: string) {
  let el = document.head.querySelector(selector) as HTMLMetaElement | null;
  if (!el) {
    el = document.createElement('meta');
    Object.entries(attrs).forEach(([k, v]) => el!.setAttribute(k, v));
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

function upsertLink(rel: string, href: string) {
  let el = document.head.querySelector(`link[rel="${rel}"]`) as HTMLLinkElement | null;
  if (!el) {
    el = document.createElement('link');
    el.setAttribute('rel', rel);
    document.head.appendChild(el);
  }
  el.setAttribute('href', href);
}

export function applySeoMeta(meta: {
  title: string;
  description: string;
  canonicalPath: string;
  ogType?: 'website' | 'article';
  robots?: string;
  image?: string;
  imageAlt?: string;
  keywords?: string;
}) {
  const cleanPath = meta.canonicalPath.startsWith('/') ? meta.canonicalPath : `/${meta.canonicalPath}`;
  const canonicalUrl = cleanPath === '/' ? `${SITE_URL}/` : `${SITE_URL}${cleanPath}`;
  const imageUrl = meta.image || DEFAULT_OG_IMAGE;
  const imageAlt = meta.imageAlt || DEFAULT_OG_IMAGE_ALT;

  document.title = meta.title;
  upsertMeta('meta[name="description"]', { name: 'description' }, meta.description);
  upsertMeta('meta[name="robots"]', { name: 'robots' }, meta.robots || 'index, follow');
  if (meta.keywords) {
    // Intentionally omitted: modern search engines (Google & Bing) ignore meta keywords
  }
  upsertLink('canonical', canonicalUrl);

  upsertMeta('meta[property="og:title"]', { property: 'og:title' }, meta.title);
  upsertMeta('meta[property="og:description"]', { property: 'og:description' }, meta.description);
  upsertMeta('meta[property="og:type"]', { property: 'og:type' }, meta.ogType || 'website');
  upsertMeta('meta[property="og:url"]', { property: 'og:url' }, canonicalUrl);
  upsertMeta('meta[property="og:site_name"]', { property: 'og:site_name' }, SITE_NAME);
  upsertMeta('meta[property="og:image"]', { property: 'og:image' }, imageUrl);
  upsertMeta('meta[property="og:image:alt"]', { property: 'og:image:alt' }, imageAlt);

  upsertMeta('meta[name="twitter:card"]', { name: 'twitter:card' }, 'summary_large_image');
  upsertMeta('meta[name="twitter:title"]', { name: 'twitter:title' }, meta.title);
  upsertMeta('meta[name="twitter:description"]', { name: 'twitter:description' }, meta.description);
  upsertMeta('meta[name="twitter:image"]', { name: 'twitter:image' }, imageUrl);
  upsertMeta('meta[name="twitter:image:alt"]', { name: 'twitter:image:alt' }, imageAlt);
}

export function setDynamicJsonLd(id: string, data: unknown | null) {
  const existing = document.getElementById(id);
  if (!data) {
    existing?.remove();
    return;
  }
  let el = existing as HTMLScriptElement | null;
  if (!el) {
    el = document.createElement('script');
    el.id = id;
    el.type = 'application/ld+json';
    document.head.appendChild(el);
  }
  el.textContent = JSON.stringify(data);
}

export const RouteSeo: React.FC = () => {
  const { pathname } = useLocation();

  useEffect(() => {
    const normalized = pathname !== '/' ? pathname.replace(/\/+$/, '') : '/';
    const matched = ROUTE_SEO[normalized];
    if (matched) {
      applySeoMeta({
        title: matched.title,
        description: matched.description,
        canonicalPath: matched.path,
        ogType: matched.ogType,
        robots: matched.robots,
        keywords: matched.keywords,
      });
      if (normalized !== '/') {
        const label = normalized.replace(/^\/+/, '').replace(/^\w/, (c) => c.toUpperCase());
        setDynamicJsonLd('gcmsit-breadcrumb-jsonld', {
          '@context': 'https://schema.org',
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Home', item: `${SITE_URL}/` },
            { '@type': 'ListItem', position: 2, name: label, item: `${SITE_URL}${normalized}` },
          ],
        });
      } else {
        setDynamicJsonLd('gcmsit-breadcrumb-jsonld', null);
      }
      if (normalized !== '/events') {
        setDynamicJsonLd('gcmsit-events-jsonld', null);
      }
      return;
    }

    if (/^\/events\/[^/]+\/register$/i.test(normalized)) {
      applySeoMeta({
        title: 'Event Registration | Greenovation Club MSIT Kolkata',
        description:
          'Register or view official standings for a Greenovation Club MSIT sustainability event at Meghnad Saha Institute of Technology, Kolkata.',
        canonicalPath: normalized,
        ogType: 'website',
        robots: 'noindex, follow',
      });
      return;
    }

    applySeoMeta({
      title: 'Page Not Found | Greenovation Club MSIT',
      description: 'The requested page could not be found on the Greenovation Club MSIT website.',
      canonicalPath: normalized,
      ogType: 'website',
      robots: 'noindex, nofollow',
    });
  }, [pathname]);

  return null;
};

