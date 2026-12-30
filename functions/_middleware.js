const PROD_HOST = "greenovationclubmsit.pages.dev";
const INDEXNOW_KEY = "7bd1d568586247539b6de1e833a7a76f";

const KNOWN_SPA_ROUTES = new Set([
  "/",
  "/events",
  "/events/",
  "/achievements",
  "/achievements/",
  "/members",
  "/members/",
  "/gallery",
  "/gallery/",
  "/register",
  "/register/",
  "/contact",
  "/contact/",
]);
const EVENT_REGISTER_ROUTE_RE = /^\/events\/[^/]+\/register\/?$/i;
const STATIC_PREFIXES = [
  "/api/",
  "/data/",
  "/assets/",
  "/images/",
  "/pdfs/",
  "/sounds/",
  "/.well-known/",
];
const STATIC_FILES = new Set([
  "/robots.txt",
  "/sitemap.xml",
  "/llms.txt",
  "/site.webmanifest",
  "/favicon.ico",
  `/${INDEXNOW_KEY}.txt`,
]);

const NOT_FOUND_HTML = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>404 Page Not Found | Greenovation Club MSIT</title>
    <meta name="robots" content="noindex, nofollow" />
    <style>
      body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0f1923;color:#e2e8f0;font-family:Inter,system-ui,sans-serif;text-align:center;padding:24px;box-sizing:border-box}
      .card{max-width:560px;width:100%;border:1px solid rgba(22,255,141,.3);background:#1c2835;padding:40px 32px;box-sizing:border-box}
      .brand{margin:0 0 18px;font-size:12px;letter-spacing:.25em;text-transform:uppercase;color:#16ff8d;font-weight:600}
      h1{margin:0 0 8px;color:#fff;font-size:52px;letter-spacing:.05em;line-height:1}
      h2{margin:0 0 14px;color:#e2e8f0;font-size:20px;font-weight:600}
      p{margin:0 0 24px;color:#94a3b8;line-height:1.6;font-size:15px}
      .cta{display:inline-block;padding:12px 26px;background:#16ff8d;color:#0f1923;text-decoration:none;font-weight:700;text-transform:uppercase;letter-spacing:.1em;font-size:13px;margin-bottom:28px}
      nav{border-top:1px solid rgba(255,255,255,.1);padding-top:20px;display:flex;flex-wrap:wrap;justify-content:center;gap:12px 18px;font-size:13px}
      nav a{color:#cbd5e1;text-decoration:none}
      nav a:hover{color:#16ff8d;text-decoration:underline}
      .help{margin:18px 0 0;font-size:12px;color:#64748b}
      .help a{color:#16ff8d;text-decoration:none}
    </style>
  </head>
  <body>
    <main class="card">
      <p class="brand">Greenovation Club MSIT</p>
      <h1>404</h1>
      <h2>We couldn't find that page</h2>
      <p>The link may be broken, outdated, or the page may have moved. Use the links below to get back on track.</p>
      <a class="cta" href="/">Go to Homepage</a>
      <nav aria-label="Popular pages">
        <a href="/events">Events</a>
        <a href="/achievements">Achievements</a>
        <a href="/members">Members</a>
        <a href="/gallery">Gallery</a>
        <a href="/register">Register</a>
        <a href="/contact">Contact</a>
      </nav>
      <p class="help">Still looking for something? Email <a href="mailto:greenovationclub@msit.edu.in">greenovationclub@msit.edu.in</a>.</p>
    </main>
  </body>
</html>`;

const LLMS_TXT = `# Greenovation Club MSIT

> Official sustainability, eco-innovation, and green-tech student club at Meghnad Saha Institute of Technology (MSIT), Kolkata, West Bengal, India. Established in 2023, the club leads clean air campus initiatives, sustainable engineering workshops, waste-to-wonder exhibitions, and ecological drives.

## Site Overview

- Website: https://greenovationclubmsit.pages.dev/
- Organization: Greenovation Club MSIT (Meghnad Saha Institute of Technology)
- Location: Behind Urbana Complex, Near Ruby General Hospital, Anandapur Rd, Uchhepota, Kolkata, West Bengal 700150, India
- Email: greenovationclub@msit.edu.in
- Sitemap: https://greenovationclubmsit.pages.dev/sitemap.xml

## Key Pages

- [Home](https://greenovationclubmsit.pages.dev/): Club overview, mission statement, faculty advisors, and founding members.
- [Events & Workshops](https://greenovationclubmsit.pages.dev/events): Sustainability events, clean air campus initiatives, eco-festivals, and green-tech workshops hosted at MSIT Kolkata.
- [Achievements & Milestones](https://greenovationclubmsit.pages.dev/achievements): Environmental awards, campus sustainability milestones, and student eco-innovation recognitions.
- [Team & Faculty Members](https://greenovationclubmsit.pages.dev/members): Faculty advisors, founding leads, core executives, and alumni driving the club.
- [Media Gallery & Publications](https://greenovationclubmsit.pages.dev/gallery): Event photography, annual sustainability reports, and eco-innovation magazines.
- [Join / Registration](https://greenovationclubmsit.pages.dev/register): Membership intake and registration information for students interested in sustainable engineering and green-tech.
- [Contact](https://greenovationclubmsit.pages.dev/contact): Campus HQ address, email, and official social media channels.

## Official Profiles

- [LinkedIn](https://www.linkedin.com/company/greenovation-club-meghnad-saha-institute-of-technology/)
- [Instagram](https://www.instagram.com/greenovation_msit/)
- [YouTube](https://www.youtube.com/@GreenovationClubofMSIT)

## Agentic Resource Discovery

- [ARD Manifest](https://greenovationclubmsit.pages.dev/.well-known/ard.json): Machine-readable Agentic Resource Discovery manifest (currently no public MCP or A2A agent endpoints are exposed).
`;

const ARD_MANIFEST = JSON.stringify(
  {
    specVersion: "0.91",
    host: {
      displayName: "Greenovation Club MSIT",
      identifier: "did:web:greenovationclubmsit.pages.dev",
    },
    entries: [],
  },
  null,
  2
);

function withNoIndexIfNonProd(headers, isProd) {
  if (!isProd) {
    headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  }
  return headers;
}

export async function onRequest(context) {
  const url = new URL(context.request.url);
  const host = url.hostname.toLowerCase();
  const isProd = host === PROD_HOST;

  // Serve Disallow-all robots.txt on non-prod hosts (test & preview deployments)
  if (!isProd && url.pathname === "/robots.txt") {
    return new Response("User-agent: *\nDisallow: /\n", {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Robots-Tag": "noindex, nofollow, noarchive",
        "Cache-Control": "public, max-age=3600",
      },
    });
  }

  // Serve IndexNow verification key file ONLY on production (never on test/preview hosts)
  if (url.pathname === `/${INDEXNOW_KEY}.txt`) {
    if (!isProd) {
      return new Response("Not Found\n", {
        status: 404,
        headers: {
          "Content-Type": "text/plain; charset=utf-8",
          "X-Robots-Tag": "noindex, nofollow, noarchive",
        },
      });
    }
    return new Response(INDEXNOW_KEY, {
      status: 200,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  // Always serve /llms.txt with proper text/plain content type (avoid SPA HTML fallback)
  if (url.pathname === "/llms.txt") {
    const headers = withNoIndexIfNonProd(
      new Headers({
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=86400",
        "X-Content-Type-Options": "nosniff",
      }),
      isProd
    );
    return new Response(LLMS_TXT, { status: 200, headers });
  }

  // Always serve ARD manifests directly so dot-directories are never dropped or turned into HTML
  if (
    url.pathname === "/.well-known/ard.json" ||
    url.pathname === "/.well-known/ai-catalog.json"
  ) {
    const headers = withNoIndexIfNonProd(
      new Headers({
        "Content-Type": "application/json; charset=utf-8",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "public, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      }),
      isProd
    );
    return new Response(ARD_MANIFEST, { status: 200, headers });
  }

  const path = url.pathname;
  const isKnownRoute =
    KNOWN_SPA_ROUTES.has(path) ||
    EVENT_REGISTER_ROUTE_RE.test(path) ||
    STATIC_FILES.has(path) ||
    STATIC_PREFIXES.some((prefix) => path.startsWith(prefix)) ||
    /\.[a-z0-9]{1,8}$/i.test(path);

  // Prevent Soft-404s: return a real HTTP 404 (noindex) for unknown non-route paths
  if (!isKnownRoute) {
    const notFoundHeaders = withNoIndexIfNonProd(
      new Headers({
        "Content-Type": "text/html; charset=utf-8",
        "X-Robots-Tag": "noindex, nofollow",
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-cache",
      }),
      isProd
    );
    return new Response(NOT_FOUND_HTML, { status: 404, headers: notFoundHeaders });
  }

  const response = await context.next();
  if (EVENT_REGISTER_ROUTE_RE.test(path)) {
    const headers = new Headers(response.headers);
    headers.set("X-Robots-Tag", isProd ? "noindex, follow" : "noindex, nofollow, noarchive");
    return new Response(response.body, {
      status: response.status,
      statusText: response.statusText,
      headers,
    });
  }
  if (isProd) {
    return response;
  }

  // Never allow test or preview URLs to be indexed, without affecting any app/data functionality
  const headers = new Headers(response.headers);
  headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

