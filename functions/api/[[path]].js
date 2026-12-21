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
  "proton ag",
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
  "datacamp",
  "datapacket",
  "cdnext",
  "m247",
  "packethub",
  "tefincom",
  "31173 services",
  "nforce",
  "worldstream",
  "tzulo",
  "clouvider",
  "serverius",
  "hostroyale",
  "gsl networks",
  "privax",
  "psiphon",
  "zenmate",
  "ultrasurf",
  "hotspot shield",
  "anchorfree",
  "kape technologies",
  "adguard",
  "surfeasy",
];

// Commercial VPN exit/backbone ASNs that do not originate residential or mobile ISP eyeball traffic
const KNOWN_VPN_ASNS = new Set([
  "209103", // Proton AG
  "62371",  // Proton AG
  "212238", // Datacamp Limited (Proton/Nord/Surfshark exits)
  "60068",  // Datacamp Limited / CDN77
  "9009",   // M247 Europe (Proton/Nord/Surfshark/PIA/CyberGhost)
  "136787", // TEFINCOM (NordVPN)
  "147049", // PacketHub (NordVPN)
  "43350",  // NForce Entertainment B.V. (ProtonVPN NL)
  "49981",  // WorldStream B.V. (NL VPN exits)
  "11878",  // Tzulo (VPN exits)
  "39351",  // 31173 Services AB (Mullvad)
  "203020", // HostRoyale
  "62240",  // Clouvider
  "50673",  // Serverius (NL VPN exits)
  "137409", // GSL Networks
  "60781",  // Leaseweb Netherlands
  "28753",  // Leaseweb Deutschland
  "206092", // Privax / HMA
  "209854", // CyberGhost
  "202422", // VPN transit
  "210247", // VPN transit
  "54104",  // SurfEasy / Opera VPN
]);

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
  "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Submission-Token, X-Vote-Lock",
};

function getVotedCookieName(scope) {
  return `gcmsit_voted_${String(scope || "general").replace(/[^a-zA-Z0-9_-]/g, "_")}`;
}

function parseCookieValue(request, name) {
  const raw = request.headers.get("Cookie") || "";
  if (!raw) return "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return "";
}

async function hasVotedCookie(request, scope, secret) {
  const cookieName = getVotedCookieName(scope);
  const val = parseCookieValue(request, cookieName);
  if (!val) return false;
  const payload = await verifySignedPayload(val, secret);
  return Boolean(payload && payload.typ === "voted_marker" && payload.scope === scope);
}

async function buildVotedSetCookie(scope, secret, url) {
  const cookieName = getVotedCookieName(scope);
  const token = await signPayload(
    { typ: "voted_marker", scope, iat: Date.now() },
    secret
  );
  const securePart = url?.protocol === "https:" ? "; Secure" : "";
  return `${cookieName}=${token}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Lax${securePart}`;
}

function hasBrowserVotedLock(request, scope, secret) {
  // Either a valid server-signed HttpOnly cookie OR the client multi-store healing header
  return (async () => {
    if (await hasVotedCookie(request, scope, secret)) return true;
    const lockHeader = (request.headers.get("X-Vote-Lock") || "").trim();
    if (lockHeader === "1") return true;
    return false;
  })();
}

function jsonRes(status, payload, extraHeaders = null) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...CORS_HEADERS,
      ...(extraHeaders || {}),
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
    String(env.FORM_AUTH_SECRET || "").trim() ||
    String(env.TURNSTILE_SECRET_KEY || "").trim() ||
    String(env.FLASK_SECRET_KEY || "").trim() ||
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

function extractAsnNumber(val) {
  const m = String(val || "").match(/\b(?:AS)?(\d{2,7})\b/i);
  return m ? m[1] : "";
}

function getIanaOffsetMinutes(tzName) {
  if (!tzName || typeof tzName !== "string") return null;
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tzName.trim(),
      timeZoneName: "shortOffset",
    }).formatToParts(new Date());
    const tzPart = parts.find((p) => p.type === "timeZoneName")?.value || "";
    if (tzPart === "GMT" || tzPart === "UTC") return 0;
    const m = tzPart.match(/^(?:GMT|UTC)([+-])(\d{1,2})(?::?(\d{2}))?$/);
    if (!m) return null;
    const sign = m[1] === "-" ? -1 : 1;
    return sign * (parseInt(m[2], 10) * 60 + parseInt(m[3] || "0", 10));
  } catch {
    return null;
  }
}

const CLOUD_RELAY_SAFE_RE = /\b(apple|icloud|akamai|fastly|cloudflare)\b/i;

function applyEdgeTimezoneRule(rep, request, browserTimezone) {
  if (rep.isVpn) return { isVpn: true, reason: rep.reason || "VPN/Proxy detected" };
  const orgText = `${rep.provider || ""} ${request.cf?.asOrganization || ""}`.trim();
  if (orgText && CLOUD_RELAY_SAFE_RE.test(orgText)) {
    return { isVpn: false, reason: "" };
  }
  const isHosting = Boolean(rep.isHosting);
  const isMobile = Boolean(rep.isMobile);
  const browserTz = String(browserTimezone || "").trim();
  const ipTz = String(rep.ipTimezone || request.cf?.timezone || "").trim();
  if (isHosting && !isMobile && browserTz && ipTz) {
    const bOff = getIanaOffsetMinutes(browserTz);
    const iOff = getIanaOffsetMinutes(ipTz);
    if (bOff !== null && iOff !== null) {
      const rawDiff = Math.abs(bOff - iOff);
      const diff = Math.min(rawDiff, 1440 - rawDiff);
      if (diff >= 120) {
        return {
          isVpn: true,
          reason: `Datacenter/VPN network mismatch (browser ${browserTz} vs IP ${ipTz})`,
        };
      }
    }
  }
  return { isVpn: false, reason: "" };
}

async function checkEdgeVpn(request, env, clientIp, browserTimezone = "") {
  for (const h of SUSPICIOUS_PROXY_HEADERS) {
    if (request.headers.get(h)) {
      return { isVpn: true, reason: `Proxy header detected (${h})` };
    }
  }
  if (String(request.cf?.country || "").toUpperCase() === "T1") {
    return { isVpn: true, reason: "Tor exit node detected (CF T1)" };
  }
  const cfAsOrg = String(request.cf?.asOrganization || "");
  const cfAsOrgLower = cfAsOrg.toLowerCase();
  const cfAsnNum = extractAsnNumber(request.cf?.asn);
  if (cfAsnNum && KNOWN_VPN_ASNS.has(cfAsnNum)) {
    return { isVpn: true, reason: `VPN/datacenter exit ASN detected (AS${cfAsnNum}${cfAsOrg ? ` ${cfAsOrg}` : ""})` };
  }
  if (cfAsOrgLower) {
    const kw = KNOWN_VPN_PROVIDERS.find((k) => cfAsOrgLower.includes(k));
    if (kw) {
      return { isVpn: true, reason: `VPN provider network detected (${cfAsOrg || cfAsnNum})` };
    }
  }

  if (!isPublicEdgeIp(clientIp)) {
    return { isVpn: false, reason: "" };
  }

  const cacheKey = `vpn_v3/${encodeURIComponent(clientIp)}`;
  const cached = await cacheGetJson(cacheKey);
  if (cached && typeof cached.isVpn === "boolean") {
    return applyEdgeTimezoneRule(cached, request, browserTimezone);
  }

  let isVpn = false;
  let isHosting = false;
  let isMobile = false;
  let providerName = String(request.cf?.asOrganization || "");
  let ipTimezone = String(request.cf?.timezone || "");
  const reasons = [];
  let resolved = false;

  const pcKey = String(env?.PROXYCHECK_API_KEY || "").trim();
  const pcUrl = `https://proxycheck.io/v2/${encodeURIComponent(clientIp)}?vpn=1&asn=1${pcKey ? `&key=${encodeURIComponent(pcKey)}` : ""}`;
  const ipApiUrl = `http://ip-api.com/json/${encodeURIComponent(clientIp)}?fields=status,countryCode,timezone,isp,org,as,asname,mobile,proxy,hosting`;

  const [pcSettled, ipApiSettled] = await Promise.allSettled([
    fetch(pcUrl, {
      headers: { "User-Agent": "GreenovationSecurityGuard/1.0" },
      signal: AbortSignal.timeout(2200),
    }).then((r) => (r.ok ? r.json() : null)),
    fetch(ipApiUrl, {
      headers: { "User-Agent": "GreenovationSecurityGuard/1.0" },
      signal: AbortSignal.timeout(2200),
    }).then((r) => (r.ok ? r.json() : null)),
  ]);

  const pcData = pcSettled.status === "fulfilled" ? pcSettled.value : null;
  if (pcData && (pcData.status === "ok" || pcData.status === "warning")) {
    const entry = pcData[clientIp];
    if (entry && typeof entry === "object") {
      resolved = true;
      providerName = providerName || String(entry.provider || entry.organisation || "");
      if (entry.timezone && !ipTimezone) ipTimezone = String(entry.timezone);
      const pcType = String(entry.type || "").trim();
      const pcTypeLower = pcType.toLowerCase();
      const opName = entry.operator?.name ? ` (${entry.operator.name})` : "";
      if (String(entry.proxy || "").toLowerCase() === "yes") {
        if (!BENIGN_PROXYCHECK_TYPES.has(pcTypeLower) || Boolean(opName)) {
          isVpn = true;
          reasons.push(`${pcType || "VPN/Proxy"} detected${opName}`);
        } else if (pcTypeLower === "hosting") {
          isHosting = true;
        }
      }
      const pcAsn = extractAsnNumber(entry.asn);
      if (pcAsn && KNOWN_VPN_ASNS.has(pcAsn) && !isVpn) {
        isVpn = true;
        reasons.push(`VPN exit ASN (AS${pcAsn})`);
      }
      const text = `${entry.provider || ""} ${entry.organisation || ""} ${entry.operator?.name || ""}`.toLowerCase();
      const kw = KNOWN_VPN_PROVIDERS.find((k) => text.includes(k));
      if (kw && !isVpn) {
        isVpn = true;
        reasons.push(`VPN provider network (${kw})`);
      }
    }
  }

  const ipApiData = ipApiSettled.status === "fulfilled" ? ipApiSettled.value : null;
  if (ipApiData && ipApiData.status === "success") {
    resolved = true;
    providerName = providerName || String(ipApiData.isp || ipApiData.org || "");
    if (ipApiData.timezone) ipTimezone = String(ipApiData.timezone);
    if (ipApiData.hosting) isHosting = true;
    if (ipApiData.mobile) isMobile = true;
    if (ipApiData.proxy) {
      isVpn = true;
      reasons.push(`Proxy/VPN flagged (${ipApiData.isp || ipApiData.org || "anonymous proxy"})`);
    }
    const apiAsn = extractAsnNumber(ipApiData.as);
    if (apiAsn && KNOWN_VPN_ASNS.has(apiAsn) && !isVpn) {
      isVpn = true;
      reasons.push(`VPN exit ASN (AS${apiAsn})`);
    }
    const apiText = `${ipApiData.isp || ""} ${ipApiData.org || ""} ${ipApiData.as || ""} ${ipApiData.asname || ""}`.toLowerCase();
    const kw = KNOWN_VPN_PROVIDERS.find((k) => apiText.includes(k));
    if (kw && !isVpn) {
      isVpn = true;
      reasons.push(`Known VPN provider ASN (${kw})`);
    }
  }

  // Fallback HTTPS lookup only when both primary providers failed or rate-limited
  if (!resolved) {
    try {
      const iwRes = await fetch(`https://ipwho.is/${encodeURIComponent(clientIp)}`, {
        headers: { "User-Agent": "GreenovationSecurityGuard/1.0" },
        signal: AbortSignal.timeout(2200),
      });
      if (iwRes.ok) {
        const iwData = await iwRes.json();
        if (iwData && iwData.success !== false) {
          resolved = true;
          if (iwData.timezone?.id) ipTimezone = String(iwData.timezone.id);
          const conn = iwData.connection || {};
          const iwAsn = extractAsnNumber(conn.asn);
          if (iwAsn && KNOWN_VPN_ASNS.has(iwAsn)) {
            isVpn = true;
            reasons.push(`VPN exit ASN (AS${iwAsn})`);
          }
          const iwText = `${conn.org || ""} ${conn.isp || ""} ${conn.domain || ""}`.toLowerCase();
          const kw = KNOWN_VPN_PROVIDERS.find((k) => iwText.includes(k));
          if (kw && !isVpn) {
            isVpn = true;
            reasons.push(`Known VPN network (${kw})`);
          }
        }
      }
    } catch {
      // Continue gracefully
    }
  }

  const rep = {
    isVpn,
    reason: reasons.join("; "),
    provider: providerName,
    isHosting,
    isMobile,
    ipTimezone,
  };
  if (resolved) {
    await cachePutJson(cacheKey, rep, 3600);
  }
  return applyEdgeTimezoneRule(rep, request, browserTimezone);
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

async function buildProxyHeaders(request, env, clientIp) {
  const proxyHeaders = new Headers(request.headers);
  proxyHeaders.delete("host");
  if (request.cf?.asn) proxyHeaders.set("X-CF-ASN", String(request.cf.asn));
  if (request.cf?.asOrganization) proxyHeaders.set("X-CF-ASOrg", String(request.cf.asOrganization));
  if (request.cf?.city && !proxyHeaders.has("CF-IPCity")) proxyHeaders.set("CF-IPCity", String(request.cf.city));
  if (request.cf?.country && !proxyHeaders.has("CF-IPCountry")) proxyHeaders.set("CF-IPCountry", String(request.cf.country));
  if (request.cf?.timezone && !proxyHeaders.has("X-CF-Timezone")) proxyHeaders.set("X-CF-Timezone", String(request.cf.timezone));

  const hmacKey = String(env.TURNSTILE_SECRET_KEY || "").trim();
  if (clientIp && clientIp !== "unknown" && hmacKey) {
    const ts = String(Math.floor(Date.now() / 1000));
    const enc = new TextEncoder();
    const cryptoKey = await crypto.subtle.importKey(
      "raw",
      enc.encode(hmacKey),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"]
    );
    const sigBuf = await crypto.subtle.sign("HMAC", cryptoKey, enc.encode(`${clientIp}|${ts}`));
    proxyHeaders.set("X-Proxy-Client-IP", clientIp);
    proxyHeaders.set("X-Proxy-TS", ts);
    proxyHeaders.set("X-Proxy-Sig", toBase64Url(new Uint8Array(sigBuf)));
  }
  return proxyHeaders;
}

async function proxyToPrimary(request, env, url, clientIp, options = {}) {
  const backendBase = (env.BACKEND_URL || "").replace(/\/+$/, "");
  if (!backendBase) return null;

  const { pathOverride = null, bodyBuf = null, methodOverride = null, timeoutMs = 20000 } = options;
  const targetUrl = `${backendBase}${pathOverride || `${url.pathname}${url.search}`}`;
  const method = methodOverride || request.method;
  const proxyHeaders = await buildProxyHeaders(request, env, clientIp);

  const init = {
    method,
    headers: proxyHeaders,
    signal: AbortSignal.timeout(timeoutMs),
  };
  if (!["GET", "HEAD"].includes(method)) {
    init.body = bodyBuf !== null ? bodyBuf.slice(0) : await request.arrayBuffer();
  }
  return await fetch(targetUrl, init);
}

async function isEdgeFormAuthActive(env, request, url, clientIp) {
  const backendBase = (env.BACKEND_URL || "").replace(/\/+$/, "");
  if (!backendBase) return true;
  if (String(env.FORCE_EDGE_FORM_AUTH || "").toLowerCase() === "true") return true;

  const capKey = `backend_caps/edge_auth/${encodeURIComponent(backendBase)}`;
  const cached = await cacheGetJson(capKey);
  if (cached && typeof cached.ready === "boolean") {
    return cached.ready;
  }

  let ready = false;
  try {
    const healthRes = await proxyToPrimary(request, env, url, clientIp, {
      pathOverride: "/api/health",
      methodOverride: "GET",
      timeoutMs: 3000,
    });
    if (healthRes && healthRes.ok) {
      const data = await healthRes.json().catch(() => null);
      ready = Boolean(data?.edgeFormAuth);
    }
  } catch {
    ready = false;
  }

  // Once Render advertises edgeFormAuth=true, cache for 24h; while deploying, recheck every 45s.
  await cachePutJson(capKey, { ready }, ready ? 86400 : 45);
  return ready;
}

async function checkGlobalIpSubmitted(env, request, url, scope, clientIp) {
  if (await hasEdgeIpSubmitted(scope, clientIp)) return true;
  const backendBase = (env.BACKEND_URL || "").replace(/\/+$/, "");
  if (!backendBase || !scope || scope === "general") return false;

  const cacheKey = `ipcheck_v1/${encodeURIComponent(scope)}/${encodeURIComponent(clientIp)}`;
  const cached = await cacheGetJson(cacheKey);
  if (cached && typeof cached.submitted === "boolean") {
    return cached.submitted;
  }

  try {
    const res = await proxyToPrimary(request, env, url, clientIp, {
      pathOverride: `/api/form-auth/ip-check?scope=${encodeURIComponent(scope)}`,
      methodOverride: "GET",
      timeoutMs: 2200,
    });
    if (res && res.ok) {
      const data = await res.json().catch(() => null);
      const submitted = Boolean(data?.alreadySubmitted);
      if (submitted) {
        await markEdgeIpSubmitted(scope, clientIp);
      }
      await cachePutJson(cacheKey, { submitted }, submitted ? 3600 : 25);
      return submitted;
    }
  } catch {
    // Fail open on timeout; authoritative /submit still enforces oneSubmissionPerIp
  }
  return false;
}

async function submitToAppsScript(destUrl, request, url, clientIp, userAgent, formFields, answers, body) {
  const cfLocation = [request.cf?.city, request.cf?.region, request.cf?.country].filter(Boolean).join(", ");
  const headersList = formFields.map((f) => f.label).filter(Boolean);
  return await fetch(destUrl, {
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
}

export async function onRequest(context) {
  const { request, env } = context;
  const url = new URL(request.url);

  if (request.method === "OPTIONS") {
    return new Response(null, { status: 204, headers: CORS_HEADERS });
  }

  const backendBase = (env.BACKEND_URL || "").replace(/\/+$/, "");
  const clientIp = getEdgeClientIp(request);
  const userAgent = request.headers.get("User-Agent") || "";
  const uaHash = await sha256Hex(userAgent);
  const secret = getSigningSecret(env, url);

  // 1. Static Edge Reads (0 Render hits)
  if (url.pathname === "/api/cloudinary-status" && request.method === "GET") {
    let enabled = true;
    try {
      const cfgRes = await env.ASSETS.fetch(new URL("/data/site_config.json", url.origin));
      if (cfgRes.ok) {
        const cfg = await cfgRes.json();
        if (typeof cfg?.cloudinaryEnabled === "boolean") enabled = cfg.cloudinaryEnabled;
      }
    } catch {}
    return jsonRes(200, { cloudinaryEnabled: enabled }, { "X-Edge-Handled": "1" });
  }

  // 2. Edge-Cached Public Results & Polls (20s TTL protects Render under burst refreshes)
  if (
    request.method === "GET" &&
    backendBase &&
    (url.pathname === "/api/forms/public-results" || url.pathname === "/api/polls/results")
  ) {
    const scope = (url.searchParams.get("scope") || "recruitment").trim();
    const cache = getEdgeCache();
    const cacheReq = new Request(
      `https://gcmsit-edge-internal.local/results_cache${url.pathname}?scope=${encodeURIComponent(scope)}`,
      { method: "GET" }
    );
    if (cache) {
      try {
        const hit = await cache.match(cacheReq);
        if (hit) {
          const hitHeaders = new Headers(hit.headers);
          hitHeaders.set("X-Edge-Cache", "HIT");
          Object.entries(CORS_HEADERS).forEach(([k, v]) => hitHeaders.set(k, v));
          return new Response(hit.body, { status: hit.status, headers: hitHeaders });
        }
      } catch {}
    }

    try {
      const upstream = await proxyToPrimary(request, env, url, clientIp, { timeoutMs: 12000 });
      if (upstream && upstream.ok && cache) {
        const bodyText = await upstream.text();
        const cachedResp = new Response(bodyText, {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "public, max-age=20",
            ...CORS_HEADERS,
          },
        });
        const putPromise = cache.put(cacheReq, cachedResp.clone()).catch(() => {});
        if (typeof context.waitUntil === "function") context.waitUntil(putPromise);
        else await putPromise;
        return new Response(bodyText, {
          status: 200,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Cache-Control": "no-store",
            "X-Edge-Cache": "MISS",
            ...CORS_HEADERS,
          },
        });
      }
      if (upstream) return upstream;
    } catch {
      return jsonRes(502, { error: "Configured BACKEND_URL is temporarily unreachable.", status: 502 });
    }
  }

  // 3. Form Auth Endpoints (Edge-first when Render supports Edge HMAC tokens or when standalone)
  const isFormAuthPath = url.pathname.startsWith("/api/form-auth/");
  if (isFormAuthPath) {
    const edgeAuthReady = await isEdgeFormAuthActive(env, request, url, clientIp);
    if (!edgeAuthReady && backendBase) {
      try {
        return await proxyToPrimary(request, env, url, clientIp);
      } catch {
        return jsonRes(502, { error: "Configured BACKEND_URL is temporarily unreachable.", status: 502 });
      }
    }

    if (url.pathname === "/api/form-auth/queue-status" && request.method === "GET") {
      return jsonRes(
        200,
        { queue: { waiting: 0, active: 0, maxConcurrency: 999, mode: "edge" } },
        { "X-Edge-Handled": "1" }
      );
    }

    if (url.pathname === "/api/form-auth/status" && request.method === "GET") {
      const scope = (url.searchParams.get("scope") || "").trim();
      const rawToken = (request.headers.get("X-Submission-Token") || "").trim();
      const sess = await validateEdgeSessionToken(request, env, url, rawToken, uaHash);

      let scopeState = null;
      const statusExtraHeaders = { "X-Edge-Handled": "1" };
      if (scope) {
        const policy = await readEdgeFormPolicy(env, url, scope);
        const cookieLocked = policy.oneSubmissionPerIp
          ? await hasBrowserVotedLock(request, scope, secret)
          : false;
        const ipLocked = policy.oneSubmissionPerIp
          ? (cookieLocked || (await checkGlobalIpSubmitted(env, request, url, scope, clientIp)))
          : false;
        const alreadySubmitted = Boolean(cookieLocked || ipLocked);
        if (policy.oneSubmissionPerIp && alreadySubmitted) {
          // Self-heal HttpOnly cookie whenever IP or surviving client store confirms prior vote
          statusExtraHeaders["Set-Cookie"] = await buildVotedSetCookie(scope, secret, url);
        }
        let vpnBlocked = false;
        let vpnReason = "";
        if (policy.blockVpn) {
          const vpn = await checkEdgeVpn(request, env, clientIp, (url.searchParams.get("tz") || "").trim());
          vpnBlocked = vpn.isVpn;
          vpnReason = vpn.reason;
        }
        scopeState = {
          scope,
          oneSubmissionPerIp: policy.oneSubmissionPerIp,
          blockVpn: policy.blockVpn,
          alreadySubmitted,
          browserLocked: cookieLocked,
          vpnBlocked,
          vpnReason,
        };
      }

      const expMs = sess.valid ? Number(sess.payload.exp) : null;
      return jsonRes(
        200,
        {
          authenticated: sess.valid,
          expiresAt: expMs,
          remainingSeconds: expMs ? Math.max(0, Math.floor((expMs - Date.now()) / 1000)) : 0,
          scopeState,
        },
        statusExtraHeaders
      );
    }

    if (url.pathname === "/api/form-auth/challenge" && request.method === "POST") {
      const uaErr = isSuspiciousUserAgent(userAgent);
      if (uaErr) return jsonRes(403, { error: uaErr, code: "BOT_DETECTED", status: 403 }, { "X-Edge-Handled": "1" });

      const rawBuf = await request.arrayBuffer();
      let body = {};
      try {
        body = JSON.parse(new TextDecoder().decode(rawBuf) || "{}");
      } catch {}
      if (body?.honeypot || body?.website || body?.fax) {
        return jsonRes(403, { error: "Automated bot activity detected.", code: "BOT_DETECTED", status: 403 }, { "X-Edge-Handled": "1" });
      }

      const scope = String(body?.scope || "general").trim();
      const policy = await readEdgeFormPolicy(env, url, scope);
      if (scope && scope !== "general") {
        // If an event was just created in MongoDB before static events.json rebuilt, forward challenge to Render
        if (!policy.exists && scope.startsWith("events:") && backendBase) {
          try {
            return await proxyToPrimary(request, env, url, clientIp, { bodyBuf: rawBuf });
          } catch {
            return jsonRes(502, { error: "Configured BACKEND_URL is temporarily unreachable.", status: 502 });
          }
        }
        if (!policy.exists) return jsonRes(404, { error: "Target form does not exist.", status: 404 }, { "X-Edge-Handled": "1" });
        if (!policy.isOpen) return jsonRes(403, { error: "This form is currently closed.", status: 403 }, { "X-Edge-Handled": "1" });
      }

      if (policy.blockVpn) {
        const vpn = await checkEdgeVpn(request, env, clientIp, String(body?.timezone || body?.telemetry?.timezone || "").trim());
        if (vpn.isVpn) {
          return jsonRes(
            403,
            {
              error: "VPN, Proxy, or Tor connections are blocked for this form. Disable your VPN/proxy and try again.",
              code: "VPN_BLOCKED",
              detail: vpn.reason,
              status: 403,
            },
            { "X-Edge-Handled": "1" }
          );
        }
      }

      if (policy.oneSubmissionPerIp) {
        const cookieLocked = await hasBrowserVotedLock(request, scope, secret);
        if (cookieLocked || (await checkGlobalIpSubmitted(env, request, url, scope, clientIp))) {
          const setCookie = await buildVotedSetCookie(scope, secret, url);
          return jsonRes(
            409,
            {
              error: cookieLocked
                ? "A submission from this browser has already been recorded for this form."
                : "Only 1 submission per IP address is allowed for this form. A submission from your IP has already been recorded.",
              code: "DUPLICATE_IP_SUBMISSION",
              status: 409,
            },
            { "X-Edge-Handled": "1", "Set-Cookie": setCookie }
          );
        }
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

      return jsonRes(
        200,
        {
          challengeId: challengeToken,
          mode: "turnstile",
          siteKey: String(env.TURNSTILE_SITE_KEY || env.VITE_TURNSTILE_SITE_KEY || "").trim(),
          pow: { prefix: powPrefix, difficulty: 3 },
          expiresInSeconds: FORM_CHALLENGE_TTL_SEC,
        },
        { "X-Edge-Handled": "1" }
      );
    }

    if (url.pathname === "/api/form-auth/verify" && request.method === "POST") {
      const uaErr = isSuspiciousUserAgent(userAgent);
      if (uaErr) return jsonRes(403, { error: uaErr, code: "BOT_DETECTED", status: 403 }, { "X-Edge-Handled": "1" });

      const rawBuf = await request.arrayBuffer();
      let body = null;
      try {
        body = JSON.parse(new TextDecoder().decode(rawBuf));
      } catch {
        body = null;
      }
      if (!body || typeof body !== "object") {
        return jsonRes(400, { error: "Malformed verification payload.", status: 400 }, { "X-Edge-Handled": "1" });
      }

      const honeypot = String(body.honeypot || body.website || body.fax || "").trim();
      if (honeypot) {
        return jsonRes(403, { error: "Automated bot activity detected (honeypot triggered).", code: "BOT_DETECTED", status: 403 }, { "X-Edge-Handled": "1" });
      }

      const telemetry = body.telemetry;
      if (!telemetry || typeof telemetry !== "object") {
        return jsonRes(403, { error: "Browser verification telemetry required.", code: "BOT_DETECTED", status: 403 }, { "X-Edge-Handled": "1" });
      }
      if (telemetry.webdriver === true) {
        return jsonRes(403, { error: "Automated headless browser detected and blocked.", code: "BOT_DETECTED", status: 403 }, { "X-Edge-Handled": "1" });
      }
      if (
        Number(telemetry.screenWidth || 0) <= 0 ||
        Number(telemetry.screenHeight || 0) <= 0 ||
        Number(telemetry.languagesCount || 0) <= 0
      ) {
        return jsonRes(403, { error: "Invalid browser viewport or locale environment.", code: "BOT_DETECTED", status: 403 }, { "X-Edge-Handled": "1" });
      }

      const challengeStr = String(body.challengeId || "");
      // Non-edge challengeId falls back to Render if Render generated the challenge
      if (challengeStr && !challengeStr.includes(".") && backendBase) {
        try {
          return await proxyToPrimary(request, env, url, clientIp, { bodyBuf: rawBuf });
        } catch {
          return jsonRes(502, { error: "Configured BACKEND_URL is temporarily unreachable.", status: 502 });
        }
      }

      const scope = String(body.scope || "general").trim();
      const policy = await readEdgeFormPolicy(env, url, scope);
      if (scope && scope !== "general") {
        if (!policy.exists && scope.startsWith("events:") && backendBase) {
          try {
            return await proxyToPrimary(request, env, url, clientIp, { bodyBuf: rawBuf });
          } catch {
            return jsonRes(502, { error: "Configured BACKEND_URL is temporarily unreachable.", status: 502 });
          }
        }
        if (!policy.exists) return jsonRes(404, { error: "Target form does not exist.", status: 404 }, { "X-Edge-Handled": "1" });
        if (!policy.isOpen) return jsonRes(403, { error: "This form is currently closed.", status: 403 }, { "X-Edge-Handled": "1" });
      }
      if (policy.blockVpn) {
        const vpn = await checkEdgeVpn(request, env, clientIp, String(body?.timezone || telemetry?.timezone || "").trim());
        if (vpn.isVpn) {
          return jsonRes(
            403,
            {
              error: "VPN, Proxy, or Tor connections are blocked for this form. Disable your VPN/proxy and try again.",
              code: "VPN_BLOCKED",
              detail: vpn.reason,
              status: 403,
            },
            { "X-Edge-Handled": "1" }
          );
        }
      }
      if (policy.oneSubmissionPerIp) {
        const cookieLocked = await hasBrowserVotedLock(request, scope, secret);
        if (cookieLocked || (await checkGlobalIpSubmitted(env, request, url, scope, clientIp))) {
          const setCookie = await buildVotedSetCookie(scope, secret, url);
          return jsonRes(
            409,
            {
              error: cookieLocked
                ? "A submission from this browser has already been recorded for this form."
                : "Only 1 submission per IP address is allowed for this form.",
              code: "DUPLICATE_IP_SUBMISSION",
              status: 409,
            },
            { "X-Edge-Handled": "1", "Set-Cookie": setCookie }
          );
        }
      }

      const ch = await verifySignedPayload(challengeStr, secret);
      if (!ch || ch.typ !== "form_challenge") {
        return jsonRes(400, { error: "Verification challenge expired or invalid. Please retry.", code: "CHALLENGE_INVALID", status: 400 }, { "X-Edge-Handled": "1" });
      }
      if (Date.now() > Number(ch.exp || 0)) {
        return jsonRes(400, { error: "Verification challenge expired. Please retry.", code: "CHALLENGE_EXPIRED", status: 400 }, { "X-Edge-Handled": "1" });
      }
      const chBoundUa = ch.ua || ch.ipUa;
      if (chBoundUa && chBoundUa !== uaHash) {
        return jsonRes(403, { error: "Challenge browser mismatch. Please refresh verification.", code: "BOT_DETECTED", status: 403 }, { "X-Edge-Handled": "1" });
      }

      const chStateKey = `challenge/${ch.cid}`;
      const chState = (await cacheGetJson(chStateKey)) || { used: false };
      if (chState.used) {
        return jsonRes(400, { error: "Verification challenge already consumed. Please retry.", code: "CHALLENGE_INVALID", status: 400 }, { "X-Edge-Handled": "1" });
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
          return jsonRes(
            403,
            {
              error: `Authentication check failed (${errCodes}). Please try again.`,
              code: "TURNSTILE_FAILED",
              status: 403,
            },
            { "X-Edge-Handled": "1" }
          );
        }
      } else if (powNonce && ch.powPrefix) {
        const diff = Math.max(2, Number(ch.powDifficulty || 3));
        const hex = await sha256Hex(`${ch.powPrefix}:${powNonce}`);
        if (!hex.startsWith("0".repeat(diff))) {
          return jsonRes(403, { error: "Device verification check failed. Please retry.", code: "POW_FAILED", status: 403 }, { "X-Edge-Handled": "1" });
        }
        if (Number(body.solveMs || 0) < 350) {
          return jsonRes(403, { error: "Verification completed too rapidly. Please retry.", code: "BOT_DETECTED", status: 403 }, { "X-Edge-Handled": "1" });
        }
      } else {
        return jsonRes(400, { error: "Please complete authentication verification.", code: "TURNSTILE_FAILED", status: 400 }, { "X-Edge-Handled": "1" });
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

      return jsonRes(
        200,
        {
          success: true,
          token: sessionToken,
          expiresAt,
          ttlSeconds: FORM_SESSION_TTL_SEC,
          message: "Human verification successful. 30-minute session active.",
        },
        { "X-Edge-Handled": "1" }
      );
    }

    if (url.pathname === "/api/form-auth/terminate" && request.method === "POST") {
      const rawBuf = await request.arrayBuffer();
      let rawToken = (request.headers.get("X-Submission-Token") || "").trim();
      if (!rawToken) {
        const txt = new TextDecoder().decode(rawBuf);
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
      // Sync revocation asynchronously to Render so all POPs reject terminated tokens
      if (backendBase && rawToken) {
        const syncPromise = proxyToPrimary(request, env, url, clientIp, {
          bodyBuf: rawBuf,
          timeoutMs: 5000,
        }).catch(() => null);
        if (typeof context.waitUntil === "function") context.waitUntil(syncPromise);
        else await syncPromise;
      }
      return jsonRes(200, { success: true, terminated, message: "Session terminated." }, { "X-Edge-Handled": "1" });
    }
  }

  // 4. Protected Form Submissions: Edge Pre-Validation -> Render Authoritative Storage (+ Apps Script fallback)
  if (request.method === "POST") {
    const evMatch = url.pathname.match(/^\/api\/events\/([^/]+)\/submit$/);
    const isRecruitment = url.pathname === "/api/recruitment/submit";
    if (evMatch || isRecruitment) {
      const uaErr = isSuspiciousUserAgent(userAgent);
      if (uaErr) return jsonRes(403, { error: uaErr, code: "BOT_DETECTED", status: 403 }, { "X-Edge-Handled": "1" });

      const rawBuf = await request.arrayBuffer();
      let body = null;
      try {
        body = JSON.parse(new TextDecoder().decode(rawBuf));
      } catch {
        body = null;
      }
      if (!body || typeof body !== "object") {
        return jsonRes(400, { error: "Malformed JSON submission payload.", status: 400 }, { "X-Edge-Handled": "1" });
      }
      if (body.honeypot || body.website || body.fax) {
        return jsonRes(403, { error: "Automated bot activity detected.", code: "BOT_DETECTED", status: 403 }, { "X-Edge-Handled": "1" });
      }

      const rawToken = (request.headers.get("X-Submission-Token") || body.sessionToken || "").trim();
      if (!rawToken) {
        return jsonRes(401, { error: "Authentication required before filling or submitting.", code: "AUTH_REQUIRED", status: 401 }, { "X-Edge-Handled": "1" });
      }
      if (!backendBase || rawToken.includes(".")) {
        const sess = await validateEdgeSessionToken(request, env, url, rawToken, uaHash);
        if (!sess.valid) {
          return jsonRes(401, { error: sess.reason, code: "AUTH_REQUIRED", status: 401 }, { "X-Edge-Handled": "1" });
        }
      }

      const scope = isRecruitment ? "recruitment" : `events:${decodeURIComponent(evMatch[1])}`;
      const policy = await readEdgeFormPolicy(env, url, scope);
      if (policy.exists) {
        if (!policy.isOpen) {
          return jsonRes(403, { error: "This form is currently closed.", status: 403 }, { "X-Edge-Handled": "1" });
        }
        if (policy.blockVpn) {
          const vpn = await checkEdgeVpn(request, env, clientIp, String(body?.timezone || "").trim());
          if (vpn.isVpn) {
            return jsonRes(
              403,
              {
                error: "VPN, Proxy, or Tor connections are blocked for this form. Disable your VPN/proxy and try again.",
                code: "VPN_BLOCKED",
                detail: vpn.reason,
                status: 403,
              },
              { "X-Edge-Handled": "1" }
            );
          }
        }
        if (policy.oneSubmissionPerIp) {
          const cookieLocked = await hasBrowserVotedLock(request, scope, secret);
          if (cookieLocked || (await hasEdgeIpSubmitted(scope, clientIp))) {
            const setCookie = await buildVotedSetCookie(scope, secret, url);
            return jsonRes(
              409,
              {
                error: cookieLocked
                  ? "A submission from this browser has already been recorded for this form."
                  : "Only 1 submission per IP address is allowed for this form. A submission from your IP has already been recorded.",
                code: "DUPLICATE_IP_SUBMISSION",
                status: 409,
              },
              { "X-Edge-Handled": "1", "Set-Cookie": setCookie }
            );
          }
        }
      } else if (!backendBase) {
        return jsonRes(404, { error: "Form not found.", status: 404 }, { "X-Edge-Handled": "1" });
      }

      const answers = body.answers && typeof body.answers === "object" ? body.answers : {};
      if (!Object.keys(answers).length) {
        return jsonRes(400, { error: "Form answers are required.", status: 400 }, { "X-Edge-Handled": "1" });
      }
      if (policy.exists && policy.formFields.length) {
        const fieldErr = validateEdgeAnswers(answers, policy.formFields);
        if (fieldErr) return jsonRes(400, { error: fieldErr, status: 400 }, { "X-Edge-Handled": "1" });
      }

      // Forward verified submission to Render Primary for MongoDB Analytics + private Google Sheets + atomic IP lock
      if (backendBase) {
        let backendRes = null;
        try {
          backendRes = await proxyToPrimary(request, env, url, clientIp, { bodyBuf: rawBuf, timeoutMs: 25000 });
        } catch {
          backendRes = null;
        }

        if (backendRes && backendRes.status < 502) {
          if ((backendRes.status === 201 || backendRes.status === 409) && policy.oneSubmissionPerIp) {
            await markEdgeIpSubmitted(scope, clientIp);
            const setCookie = await buildVotedSetCookie(scope, secret, url);
            const outHeaders = new Headers(backendRes.headers);
            outHeaders.append("Set-Cookie", setCookie);
            return new Response(backendRes.body, {
              status: backendRes.status,
              statusText: backendRes.statusText,
              headers: outHeaders,
            });
          }
          return backendRes;
        }
      }

      // Standalone or Render-outage fallback to direct Google Apps Script URL
      const destUrl = policy.destUrl || String(env.APPS_SCRIPT_FALLBACK_URL || "").trim();
      if (/^https:\/\/script\.google\.com\/macros\/s\//i.test(destUrl)) {
        try {
          const hookRes = await submitToAppsScript(destUrl, request, url, clientIp, userAgent, policy.formFields, answers, body);
          if (hookRes.ok) {
            const extra = { "X-Edge-Handled": "1" };
            if (policy.oneSubmissionPerIp) {
              await markEdgeIpSubmitted(scope, clientIp);
              extra["Set-Cookie"] = await buildVotedSetCookie(scope, secret, url);
            }
            return jsonRes(
              201,
              {
                success: true,
                storage: "apps_script",
                message: "Submitted directly to Google Sheets.",
              },
              extra
            );
          }
        } catch {}
      }

      return jsonRes(backendBase ? 502 : 503, {
        error: backendBase
          ? "Configured BACKEND_URL is temporarily unreachable."
          : "Submission backend URL is not configured on Cloudflare Pages. Set BACKEND_URL in Cloudflare Pages settings (or run the local Flask server on localhost:8080).",
        status: backendBase ? 502 : 503,
      });
    }
  }

  // 5. All Remaining CMS / Admin / Super Admin / Analytics / Publish Routes -> Render Primary
  if (backendBase) {
    try {
      return await proxyToPrimary(request, env, url, clientIp);
    } catch {
      return jsonRes(502, {
        error: "Configured BACKEND_URL is temporarily unreachable.",
        status: 502,
      });
    }
  }

  if (url.pathname === "/api/health" && request.method === "GET") {
    return jsonRes(200, { status: "ok", edge: true });
  }

  return jsonRes(503, {
    error: "Backend API URL not configured on Cloudflare Pages. Start the local Flask server (localhost:8080) or set BACKEND_URL / VITE_BACKEND_URL.",
    status: 503,
  });
}
