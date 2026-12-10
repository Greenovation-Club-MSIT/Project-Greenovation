const MIN_HUMAN_SOLVE_MS = 800;
const POW_DIFFICULTY_ZEROS = 4;
const FORM_CHALLENGE_TTL_SEC = 300;
const FORM_SESSION_TTL_SEC = 1800;

const BOT_UA_RE =
  /(curl\/|wget\/|python-requests|python-urllib|python\/|aiohttp|httpx|httpie|scrapy|go-http-client|java\/|okhttp|axios\/|node-fetch|undici|postmanruntime|insomnia|headlesschrome|phantomjs|slimerjs|puppeteer|playwright|selenium|webdriver|libwww-perl|nikto|sqlmap|\bbot\b|\bspider\b|\bcrawler\b)/i;

const SUSPICIOUS_PROXY_HEADERS = [
  "X-Anonymizer",
  "X-Tor-Exit",
];

const KNOWN_VPN_PROVIDERS = [
  "mullvad",
  "nordvpn",
  "protonvpn",
  "proton vpn",
  "surfshark",
  "expressvpn",
  "cyberghost",
  "windscribe",
  "private internet access",
  "torguard",
  "tunnelbear",
  "ivacy",
  "hide.me",
  "ipvanish",
  "vyprvpn",
  "purevpn",
  "airvpn",
  "perfect privacy",
  "azirevpn",
  "ivpn",
  "cloudflare warp",
];

const BENIGN_PROXYCHECK_TYPES = new Set([
  "hosting",
  "business",
  "education",
  "wireless",
  "residential",
]);

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Submission-Token",
};

function jsonRes(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS,
    },
  });
}

function getEdgeCache() {
  return typeof caches !== "undefined" && caches.default ? caches.default : null;
}

async function cacheGetJson(key) {
  const cache = getEdgeCache();
  if (!cache) return null;
  try {
    const res = await cache.match(new Request(`https://gcmsit-edge-internal.local/${key}`, { method: "GET" }));
    if (!res) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function cachePutJson(key, value, ttlSec) {
  const cache = getEdgeCache();
  if (!cache) return;
  try {
    await cache.put(
      new Request(`https://gcmsit-edge-internal.local/${key}`, { method: "GET" }),
      new Response(JSON.stringify(value), {
        headers: {
          "Content-Type": "application/json",
          "Cache-Control": `public, max-age=${Math.max(1, Math.floor(ttlSec))}`,
        },
      })
    );
  } catch {
    // Ignore cache write errors
  }
}

function bytesToBase64(bytes) {
  let bin = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    bin += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(bin);
}

function toBase64Url(bytes) {
  return bytesToBase64(bytes).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function fromBase64Url(str) {
  const b64 = str.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((str.length + 3) % 4);
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function sha256Hex(text) {
  const data = new TextEncoder().encode(text);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function randomHex(byteLen) {
  const bytes = new Uint8Array(byteLen);
  crypto.getRandomValues(bytes);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

function getSigningSecret(env, url) {
  return (
    env.FORM_AUTH_SECRET ||
    env.FLASK_SECRET_KEY ||
    env.CF_PAGES_COMMIT_SHA ||
    `gcmsit-edge-auth-v1:${url.hostname}`
  );
}

async function signPayload(payloadObj, secret) {
  const enc = new TextEncoder();
  const payloadB64 = toBase64Url(enc.encode(JSON.stringify(payloadObj)));
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const sig = await crypto.subtle.sign("HMAC", key, enc.encode(payloadB64));
  return `${payloadB64}.${toBase64Url(new Uint8Array(sig))}`;
}

async function verifySignedPayload(token, secret) {
  if (!token || typeof token !== "string" || !token.includes(".")) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [payloadB64, sigB64] = parts;
  try {
    const enc = new TextEncoder();
    const key = await crypto.subtle.importKey(
      "raw",
      enc.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"]
    );
    const sigBytes = fromBase64Url(sigB64);
    const ok = await crypto.subtle.verify("HMAC", key, sigBytes, enc.encode(payloadB64));
    if (!ok) return null;
    const jsonStr = new TextDecoder().decode(fromBase64Url(payloadB64));
    return JSON.parse(jsonStr);
  } catch {
    return null;
  }
}

function getEdgeClientIp(request) {
  const raw =
    request.headers.get("CF-Connecting-IP") ||
    request.headers.get("True-Client-IP") ||
    (request.headers.get("X-Forwarded-For") || "").split(",")[0].trim() ||
    "unknown";
  return raw.trim() || "unknown";
}

function isSuspiciousUserAgent(ua) {
  const clean = String(ua || "").trim();
  if (clean.length < 12) return "Missing or invalid browser User-Agent.";
  if (BOT_UA_RE.test(clean)) return "Automated bot or script User-Agent blocked.";
  return "";
}

function isPublicEdgeIp(ip) {
  if (!ip || ip === "unknown") return false;
  if (ip === "::1" || ip.startsWith("127.") || ip.startsWith("10.") || ip.startsWith("192.168.")) return false;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return false;
  if (/^f[cd]/i.test(ip) || /^fe80:/i.test(ip)) return false;
  return true;
}

async function checkEdgeVpn(request, clientIp) {
  for (const h of SUSPICIOUS_PROXY_HEADERS) {
    if (request.headers.get(h)) {
      return { isVpn: true, reason: `Proxy header detected (${h})` };
    }
  }
  const asOrg = String(request.cf?.asOrganization || "").toLowerCase();
  const asn = String(request.cf?.asn || "");
  if (asOrg) {
    const kw = KNOWN_VPN_PROVIDERS.find((k) => asOrg.includes(k));
    if (kw) {
      return { isVpn: true, reason: `VPN provider network detected (${request.cf.asOrganization || asn})` };
    }
  }

  if (!isPublicEdgeIp(clientIp)) {
    return { isVpn: false, reason: "" };
  }

  const cacheKey = `vpn_v2/${encodeURIComponent(clientIp)}`;
  const cached = await cacheGetJson(cacheKey);
  if (cached && typeof cached.isVpn === "boolean") {
    return cached;
  }

  let isVpn = false;
  const reasons = [];
  let resolved = false;

  try {
    const pcRes = await fetch(`https://proxycheck.io/v2/${encodeURIComponent(clientIp)}?vpn=1&asn=1`, {
      headers: { "User-Agent": "GreenovationSecurityGuard/1.0" },
      signal: AbortSignal.timeout(2500),
    });
    if (pcRes.ok) {
      const pcData = await pcRes.json();
      const entry = pcData?.[clientIp];
      if (entry && typeof entry === "object") {
        resolved = true;
        const pcType = String(entry.type || "").trim();
        const pcTypeLower = pcType.toLowerCase();
        const opName = entry.operator?.name ? ` (${entry.operator.name})` : "";
        if (String(entry.proxy || "").toLowerCase() === "yes" && (!BENIGN_PROXYCHECK_TYPES.has(pcTypeLower) || Boolean(opName))) {
          isVpn = true;
          reasons.push(`${pcType || "VPN/Proxy"} detected${opName}`);
        } else {
          const text = `${entry.provider || ""} ${entry.organisation || ""}`.toLowerCase();
          const kw = KNOWN_VPN_PROVIDERS.find((k) => text.includes(k));
          if (kw) {
            isVpn = true;
            reasons.push(`VPN provider network (${kw})`);
          }
        }
      }
    }
  } catch {
    // Continue gracefully
  }

  const result = { isVpn, reason: reasons.join("; ") };
  if (resolved) {
    await cachePutJson(cacheKey, result, 3600);
  }
  return result;
}

async function readEdgeFormPolicy(env, url, scope) {
  if (!env.ASSETS || !scope || scope === "general") {
    return { scope: scope || "general", exists: true, isOpen: true, oneSubmissionPerIp: false, blockVpn: false, formFields: [], destUrl: "" };
  }

  if (scope === "recruitment") {
    try {
      const res = await env.ASSETS.fetch(new URL("/data/site_config.json", url.origin));
      if (res.ok) {
        const cfg = await res.json();
        const rec = cfg?.recruitment || {};
        return {
          scope: "recruitment",
          exists: true,
          isOpen: Boolean(rec.isOpen),
          oneSubmissionPerIp: Boolean(rec.oneSubmissionPerIp),
          blockVpn: Boolean(rec.blockVpn),
          formFields: Array.isArray(rec.formFields) ? rec.formFields : [],
          destUrl: String(rec.sheetUrl || rec.submitUrl || "").trim(),
        };
      }
    } catch {}
    return { scope: "recruitment", exists: true, isOpen: false, oneSubmissionPerIp: false, blockVpn: false, formFields: [], destUrl: "" };
  }

  if (scope.startsWith("events:")) {
    const eventId = scope.slice("events:".length);
    try {
      const res = await env.ASSETS.fetch(new URL("/data/events.json", url.origin));
      if (res.ok) {
        const evJson = await res.json();
        const list = Array.isArray(evJson) ? evJson : evJson?.events || [];
        const ev = list.find((e) => e && e.id === eventId);
        if (!ev) {
          return { scope, exists: false, isOpen: false, oneSubmissionPerIp: false, blockVpn: false, formFields: [], destUrl: "" };
        }
        let isPast = false;
        if (ev.endTime !== undefined && ev.endTime !== null && ev.endTime !== "") {
          const ts = Number(ev.endTime);
          const endMs = ts > 10_000_000_000 ? ts : ts * 1000;
          isPast = Date.now() > endMs;
        }
        const fc = ev.formConfig || {};
        return {
          scope,
          exists: true,
          isOpen: Boolean(ev.hasForm && !isPast),
          oneSubmissionPerIp: Boolean(fc.oneSubmissionPerIp),
          blockVpn: Boolean(fc.blockVpn),
          formFields: Array.isArray(fc.formFields) ? fc.formFields : [],
          destUrl: String(fc.sheetUrl || fc.submitUrl || "").trim(),
        };
      }
    } catch {}
  }

  return { scope, exists: false, isOpen: false, oneSubmissionPerIp: false, blockVpn: false, formFields: [], destUrl: "" };
}

function validateEdgeAnswers(answers, formFields) {
  if (!Array.isArray(formFields)) return "";
  for (const f of formFields) {
    if (!f || !f.label) continue;
    const label = String(f.label).trim();
    const ftype = String(f.type || "text").toLowerCase();
    const required = Boolean(f.required);
    const opts = Array.isArray(f.options) ? f.options.map((o) => String(o)) : [];
    const maxSel = f.maxSelections ? Number(f.maxSelections) : null;
    const val = answers[label];

    if (["radio", "checkbox", "poll"].includes(ftype)) {
      const selected = Array.isArray(val)
        ? [...new Set(val.map((v) => String(v).trim()).filter(Boolean))]
        : String(val || "").trim()
          ? [String(val).trim()]
          : [];
      if (required && selected.length === 0) return `Please complete "${label}".`;
      if (opts.length && selected.some((s) => !opts.includes(s))) {
        return `Invalid option selected for "${label}".`;
      }
      const cap =
        maxSel && maxSel > 0
          ? maxSel
          : (ftype === "radio" || ftype === "poll") && !f.allowMultiple
            ? 1
            : null;
      if (f.exactSelections && cap !== null) {
        if (selected.length !== cap) {
          return `"${label}" requires selecting exactly ${cap} option(s).`;
        }
      } else if (cap !== null && selected.length > cap) {
        return `"${label}" allows selecting at most ${cap} option(s).`;
      }
    } else if (ftype === "select") {
      const sval = Array.isArray(val) ? val.join(", ") : String(val || "").trim();
      if (required && !sval) return `Please complete "${label}".`;
      if (sval && opts.length && !opts.includes(sval)) return `Invalid option selected for "${label}".`;
    } else {
      const sval = Array.isArray(val) ? val.join(", ") : String(val || "").trim();
      if (required && !sval) return `Please complete "${label}".`;
    }
  }
  return "";
}

async function hasEdgeIpSubmitted(scope, clientIp) {
  const res = await cacheGetJson(`iplock/${encodeURIComponent(scope)}/${encodeURIComponent(clientIp)}`);
  return Boolean(res?.submitted);
}

async function markEdgeIpSubmitted(scope, clientIp) {
  await cachePutJson(`iplock/${encodeURIComponent(scope)}/${encodeURIComponent(clientIp)}`, { submitted: true }, 30 * 86400);
}

async function validateEdgeSessionToken(request, env, url, rawToken, uaHash) {
  if (!rawToken) return { valid: false, reason: "Authentication required before filling or submitting." };
  const secret = getSigningSecret(env, url);
  const payload = await verifySignedPayload(rawToken, secret);
  if (!payload || payload.typ !== "form_session") {
    return { valid: false, reason: "Verification session expired or invalid. Please re-authenticate." };
  }
  if (Date.now() > Number(payload.exp || 0)) {
    return { valid: false, reason: "Your 30-minute verification session has expired. Please re-authenticate." };
  }
  const boundUa = payload.ua || payload.ipUa;
  if (boundUa && boundUa !== uaHash) {
    return { valid: false, reason: "Session browser mismatch. Please verify again." };
  }
  const revoked = await cacheGetJson(`revoked/${encodeURIComponent(payload.jti)}`);
  if (revoked?.terminated) {
    return { valid: false, reason: "Verification session was terminated. Please re-authenticate." };
  }
  return { valid: true, payload };
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  // If BACKEND_URL is configured on Cloudflare Pages (e.g. Render URL), proxy /api/* transparently
  const backendBase = (env.BACKEND_URL || "").replace(/\/+$/, "");
  if (backendBase) {
    const targetUrl = `${backendBase}${url.pathname}${url.search}`;
    const proxyHeaders = new Headers(request.headers);
    proxyHeaders.delete("host");
    if (request.cf?.asn) proxyHeaders.set("X-CF-ASN", String(request.cf.asn));
    if (request.cf?.asOrganization) proxyHeaders.set("X-CF-ASOrg", String(request.cf.asOrganization));
    if (request.cf?.city && !proxyHeaders.has("CF-IPCity")) proxyHeaders.set("CF-IPCity", String(request.cf.city));
    if (request.cf?.country && !proxyHeaders.has("CF-IPCountry")) proxyHeaders.set("CF-IPCountry", String(request.cf.country));

    const realClientIp = getEdgeClientIp(request);
    const hmacKey = String(env.TURNSTILE_SECRET_KEY || "").trim();
    if (realClientIp && realClientIp !== "unknown" && hmacKey) {
      const ts = String(Math.floor(Date.now() / 1000));
      const enc = new TextEncoder();
      const cryptoKey = await crypto.subtle.importKey(
        "raw",
        enc.encode(hmacKey),
        { name: "HMAC", hash: "SHA-256" },
        false,
        ["sign"]
      );
      const sigBuf = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(`${realClientIp}|${ts}`));
      proxyHeaders.set("X-Proxy-Client-IP", realClientIp);
      proxyHeaders.set("X-Proxy-TS", ts);
      proxyHeaders.set("X-Proxy-Sig", toBase64Url(new Uint8Array(sigBuf)));
    }

    const init = { method: request.method, headers: proxyHeaders };
    if (!["GET", "HEAD"].includes(request.method)) {
      init.body = await request.arrayBuffer();
    }
    try {
      return await fetch(targetUrl, init);
    } catch {
      return jsonRes(502, {
        error: "Configured BACKEND_URL is temporarily unreachable.",
        status: 502,
      });
    }
  }

  // Standalone Cloudflare Pages Edge Security & Auth Pipeline
  const clientIp = getEdgeClientIp(request);
  const userAgent = request.headers.get("User-Agent") || "";
  const uaHash = await sha256Hex(userAgent);
  const secret = getSigningSecret(env, url);

  if (url.pathname === "/api/health" && request.method === "GET") {
    return jsonRes(200, { status: "ok", edge: true });
  }

  if (url.pathname === "/api/cloudinary-status" && request.method === "GET") {
    let enabled = true;
    try {
      const cfgRes = await env.ASSETS.fetch(new URL("/data/site_config.json", url.origin));
      if (cfgRes.ok) {
        const cfg = await cfgRes.json();
        if (typeof cfg?.cloudinaryEnabled === "boolean") enabled = cfg.cloudinaryEnabled;
      }
    } catch {}
    return jsonRes(200, { cloudinaryEnabled: enabled });
  }

  if (url.pathname === "/api/form-auth/status" && request.method === "GET") {
    const scope = (url.searchParams.get("scope") || "").trim();
    const rawToken = (request.headers.get("X-Submission-Token") || "").trim();
    const sess = await validateEdgeSessionToken(request, env, url, rawToken, uaHash);

    let scopeState = null;
    if (scope) {
      const policy = await readEdgeFormPolicy(env, url, scope);
      const alreadySubmitted = Boolean(policy.oneSubmissionPerIp && (await hasEdgeIpSubmitted(scope, clientIp)));
      let vpnBlocked = false;
      let vpnReason = "";
      if (policy.blockVpn) {
        const vpn = await checkEdgeVpn(request, clientIp);
        vpnBlocked = vpn.isVpn;
        vpnReason = vpn.reason;
      }
      scopeState = {
        scope,
        oneSubmissionPerIp: policy.oneSubmissionPerIp,
        blockVpn: policy.blockVpn,
        alreadySubmitted,
        vpnBlocked,
        vpnReason,
      };
    }

    const expMs = sess.valid ? Number(sess.payload.exp) : null;
    return jsonRes(200, {
      authenticated: sess.valid,
      expiresAt: expMs,
      remainingSeconds: expMs ? Math.max(0, Math.floor((expMs - Date.now()) / 1000)) : 0,
      scopeState,
    });
  }

  if (url.pathname === "/api/form-auth/challenge" && request.method === "POST") {
    const uaErr = isSuspiciousUserAgent(userAgent);
    if (uaErr) return jsonRes(403, { error: uaErr, code: "BOT_DETECTED", status: 403 });

    const body = await request.json().catch(() => ({}));
    if (body?.honeypot || body?.website || body?.fax) {
      return jsonRes(403, { error: "Automated bot activity detected.", code: "BOT_DETECTED", status: 403 });
    }

    const scope = String(body?.scope || "general").trim();
    const policy = await readEdgeFormPolicy(env, url, scope);
    if (scope && scope !== "general") {
      if (!policy.exists) return jsonRes(404, { error: "Target form does not exist.", status: 404 });
      if (!policy.isOpen) return jsonRes(403, { error: "This form is currently closed.", status: 403 });
    }

    if (policy.blockVpn) {
      const vpn = await checkEdgeVpn(request, clientIp);
      if (vpn.isVpn) {
        return jsonRes(403, {
          error: "VPN, Proxy, or Tor connections are blocked for this form. Disable your VPN/proxy and try again.",
          code: "VPN_BLOCKED",
          detail: vpn.reason,
          status: 403,
        });
      }
    }

    if (policy.oneSubmissionPerIp && (await hasEdgeIpSubmitted(scope, clientIp))) {
      return jsonRes(409, {
        error: "Only 1 submission per IP address is allowed for this form. A submission from your IP has already been recorded.",
        code: "DUPLICATE_IP_SUBMISSION",
        status: 409,
      });
    }

    const cid = randomHex(16);
    const powPrefix = randomHex(8);
    const now = Date.now();
    const challengeToken = await signPayload(
      {
        typ: "form_challenge",
        cid,
        scope,
        ua: uaHash,
        powPrefix,
        powDifficulty: 3,
        iat: now,
        exp: now + FORM_CHALLENGE_TTL_SEC * 1000,
      },
      secret
    );

    return jsonRes(200, {
      challengeId: challengeToken,
      mode: "turnstile",
      siteKey: String(env.TURNSTILE_SITE_KEY || env.VITE_TURNSTILE_SITE_KEY || "").trim(),
      pow: { prefix: powPrefix, difficulty: 3 },
      expiresInSeconds: FORM_CHALLENGE_TTL_SEC,
    });
  }

  if (url.pathname === "/api/form-auth/verify" && request.method === "POST") {
    const uaErr = isSuspiciousUserAgent(userAgent);
    if (uaErr) return jsonRes(403, { error: uaErr, code: "BOT_DETECTED", status: 403 });

    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return jsonRes(400, { error: "Malformed verification payload.", status: 400 });
    }

    const honeypot = String(body.honeypot || body.website || body.fax || "").trim();
    if (honeypot) {
      return jsonRes(403, { error: "Automated bot activity detected (honeypot triggered).", code: "BOT_DETECTED", status: 403 });
    }

    const telemetry = body.telemetry;
    if (!telemetry || typeof telemetry !== "object") {
      return jsonRes(403, { error: "Browser verification telemetry required.", code: "BOT_DETECTED", status: 403 });
    }
    if (telemetry.webdriver === true) {
      return jsonRes(403, { error: "Automated headless browser detected and blocked.", code: "BOT_DETECTED", status: 403 });
    }
    if (
      Number(telemetry.screenWidth || 0) <= 0 ||
      Number(telemetry.screenHeight || 0) <= 0 ||
      Number(telemetry.languagesCount || 0) <= 0
    ) {
      return jsonRes(403, { error: "Invalid browser viewport or locale environment.", code: "BOT_DETECTED", status: 403 });
    }

    const scope = String(body.scope || "general").trim();
    const policy = await readEdgeFormPolicy(env, url, scope);
    if (scope && scope !== "general") {
      if (!policy.exists) return jsonRes(404, { error: "Target form does not exist.", status: 404 });
      if (!policy.isOpen) return jsonRes(403, { error: "This form is currently closed.", status: 403 });
    }
    if (policy.blockVpn) {
      const vpn = await checkEdgeVpn(request, clientIp);
      if (vpn.isVpn) {
        return jsonRes(403, {
          error: "VPN, Proxy, or Tor connections are blocked for this form. Disable your VPN/proxy and try again.",
          code: "VPN_BLOCKED",
          detail: vpn.reason,
          status: 403,
        });
      }
    }
    if (policy.oneSubmissionPerIp && (await hasEdgeIpSubmitted(scope, clientIp))) {
      return jsonRes(409, {
        error: "Only 1 submission per IP address is allowed for this form.",
        code: "DUPLICATE_IP_SUBMISSION",
        status: 409,
      });
    }

    const ch = await verifySignedPayload(String(body.challengeId || ""), secret);
    if (!ch || ch.typ !== "form_challenge") {
      return jsonRes(400, { error: "Verification challenge expired or invalid. Please retry.", code: "CHALLENGE_INVALID", status: 400 });
    }
    if (Date.now() > Number(ch.exp || 0)) {
      return jsonRes(400, { error: "Verification challenge expired. Please retry.", code: "CHALLENGE_EXPIRED", status: 400 });
    }
    const chBoundUa = ch.ua || ch.ipUa;
    if (chBoundUa && chBoundUa !== uaHash) {
      return jsonRes(403, { error: "Challenge browser mismatch. Please refresh verification.", code: "BOT_DETECTED", status: 403 });
    }

    const chStateKey = `challenge/${ch.cid}`;
    const chState = (await cacheGetJson(chStateKey)) || { used: false };
    if (chState.used) {
      return jsonRes(400, { error: "Verification challenge already consumed. Please retry.", code: "CHALLENGE_INVALID", status: 400 });
    }

    const turnstileSecret = String(env.TURNSTILE_SECRET_KEY || "").trim();
    const turnstileToken = String(body.turnstileToken || "").trim();
    const powNonce = String(body.powNonce || "").trim();
    if (turnstileToken) {
      if (!turnstileSecret) {
        return jsonRes(500, { error: "Authentication secret key is not configured on Cloudflare Pages.", status: 500 });
      }
      const verifyBody = new URLSearchParams({ secret: turnstileSecret, response: turnstileToken });
      if (isPublicEdgeIp(clientIp)) {
        verifyBody.set("remoteip", clientIp);
      }

      let tsData = null;
      try {
        const tsRes = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: verifyBody.toString(),
        });
        tsData = await tsRes.json();
      } catch {
        return jsonRes(502, { error: "Unable to reach authentication verification service.", code: "TURNSTILE_FAILED", status: 502 });
      }

      if (!tsData?.success) {
        const errCodes = Array.isArray(tsData?.["error-codes"]) ? tsData["error-codes"].join(", ") : "invalid-input-response";
        return jsonRes(403, {
          error: `Authentication check failed (${errCodes}). Please try again.`,
          code: "TURNSTILE_FAILED",
          status: 403,
        });
      }
    } else if (powNonce && ch.powPrefix) {
      const diff = Math.max(2, Number(ch.powDifficulty || 3));
      const hex = await sha256Hex(`${ch.powPrefix}:${powNonce}`);
      if (!hex.startsWith("0".repeat(diff))) {
        return jsonRes(403, { error: "Device verification check failed. Please retry.", code: "POW_FAILED", status: 403 });
      }
      if (Number(body.solveMs || 0) < 350) {
        return jsonRes(403, { error: "Verification completed too rapidly. Please retry.", code: "BOT_DETECTED", status: 403 });
      }
    } else {
      return jsonRes(400, { error: "Please complete authentication verification.", code: "TURNSTILE_FAILED", status: 400 });
    }

    await cachePutJson(chStateKey, { used: true }, FORM_CHALLENGE_TTL_SEC);

    const now = Date.now();
    const expiresAt = now + FORM_SESSION_TTL_SEC * 1000;
    const jti = randomHex(16);
    const sessionToken = await signPayload(
      {
        typ: "form_session",
        jti,
        ua: uaHash,
        iat: now,
        exp: expiresAt,
      },
      secret
    );

    return jsonRes(200, {
      success: true,
      token: sessionToken,
      expiresAt,
      ttlSeconds: FORM_SESSION_TTL_SEC,
      message: "Human verification successful. 30-minute session active.",
    });
  }

  if (url.pathname === "/api/form-auth/terminate" && request.method === "POST") {
    let rawToken = (request.headers.get("X-Submission-Token") || "").trim();
    if (!rawToken) {
      const txt = await request.text().catch(() => "");
      if (txt) {
        try {
          const parsed = JSON.parse(txt);
          rawToken = String(parsed?.token || parsed?.sessionToken || "").trim();
        } catch {}
      }
    }
    let terminated = false;
    if (rawToken) {
      const payload = await verifySignedPayload(rawToken, secret);
      if (payload?.jti) {
        await cachePutJson(`revoked/${encodeURIComponent(payload.jti)}`, { terminated: true }, FORM_SESSION_TTL_SEC);
        terminated = true;
      }
    }
    return jsonRes(200, { success: true, terminated, message: "Session terminated." });
  }

  // Protected Form Submission Handling on Cloudflare Pages Edge
  if (request.method === "POST") {
    const evMatch = url.pathname.match(/^\/api\/events\/([^/]+)\/submit$/);
    const isRecruitment = url.pathname === "/api/recruitment/submit";
    if (evMatch || isRecruitment) {
      const uaErr = isSuspiciousUserAgent(userAgent);
      if (uaErr) return jsonRes(403, { error: uaErr, code: "BOT_DETECTED", status: 403 });

      const body = await request.json().catch(() => null);
      if (!body || typeof body !== "object") {
        return jsonRes(400, { error: "Malformed JSON submission payload.", status: 400 });
      }
      if (body.honeypot || body.website || body.fax) {
        return jsonRes(403, { error: "Automated bot activity detected.", code: "BOT_DETECTED", status: 403 });
      }

      const rawToken = (request.headers.get("X-Submission-Token") || body.sessionToken || "").trim();
      const sess = await validateEdgeSessionToken(request, env, url, rawToken, uaHash);
      if (!sess.valid) {
        return jsonRes(401, { error: sess.reason, code: "AUTH_REQUIRED", status: 401 });
      }

      const scope = isRecruitment ? "recruitment" : `events:${decodeURIComponent(evMatch[1])}`;
      const policy = await readEdgeFormPolicy(env, url, scope);
      if (!policy.exists) return jsonRes(404, { error: "Form not found.", status: 404 });
      if (!policy.isOpen) return jsonRes(403, { error: "This form is currently closed.", status: 403 });

      if (policy.blockVpn) {
        const vpn = await checkEdgeVpn(request, clientIp);
        if (vpn.isVpn) {
          return jsonRes(403, {
            error: "VPN, Proxy, or Tor connections are blocked for this form. Disable your VPN/proxy and try again.",
            code: "VPN_BLOCKED",
            detail: vpn.reason,
            status: 403,
          });
        }
      }

      if (policy.oneSubmissionPerIp && (await hasEdgeIpSubmitted(scope, clientIp))) {
        return jsonRes(409, {
          error: "Only 1 submission per IP address is allowed for this form. A submission from your IP has already been recorded.",
          code: "DUPLICATE_IP_SUBMISSION",
          status: 409,
        });
      }

      const answers = body.answers && typeof body.answers === "object" ? body.answers : {};
      if (!Object.keys(answers).length) {
        return jsonRes(400, { error: "Form answers are required.", status: 400 });
      }
      const fieldErr = validateEdgeAnswers(answers, policy.formFields);
      if (fieldErr) return jsonRes(400, { error: fieldErr, status: 400 });

      const destUrl = policy.destUrl || String(env.APPS_SCRIPT_FALLBACK_URL || "").trim();
      if (/^https:\/\/script\.google\.com\/macros\/s\//i.test(destUrl)) {
        const cfLocation = [request.cf?.city, request.cf?.region, request.cf?.country].filter(Boolean).join(", ");
        const headersList = policy.formFields.map((f) => f.label).filter(Boolean);
        try {
          const hookRes = await fetch(destUrl, {
            method: "POST",
            redirect: "follow",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              submittedAt: new Date().toISOString(),
              ip: clientIp,
              country: String(request.cf?.country || "Unknown"),
              location: cfLocation || body.timezone || "Unknown",
              browser: body.browser || userAgent || "Unknown",
              source: body.source || request.headers.get("Referer") || url.origin,
              headers: headersList.length ? headersList : Object.keys(answers),
              answers,
            }),
          });
          if (hookRes.ok) {
            if (policy.oneSubmissionPerIp) {
              await markEdgeIpSubmitted(scope, clientIp);
            }
            return jsonRes(201, {
              success: true,
              storage: "apps_script",
              message: "Submitted directly to Google Sheets.",
            });
          }
        } catch {
          // Fall through to clean 503 JSON
        }
      }

      return jsonRes(503, {
        error: "Submission backend URL is not configured on Cloudflare Pages. Set BACKEND_URL in Cloudflare Pages settings (or run the local Flask server on localhost:8080).",
        status: 503,
      });
    }
  }

  return jsonRes(503, {
    error: "Backend API URL not configured on Cloudflare Pages. Start the local Flask server (localhost:8080) or set BACKEND_URL / VITE_BACKEND_URL.",
    status: 503,
  });
}
