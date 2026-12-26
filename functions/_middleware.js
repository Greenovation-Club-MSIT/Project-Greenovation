const PROD_HOST = "greenovationclubmsit.pages.dev";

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

  const response = await context.next();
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

