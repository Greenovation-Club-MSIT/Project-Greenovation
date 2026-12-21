from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone as dt_timezone
import ipaddress
import json
import os
import re
import threading
import time
import urllib.parse
import urllib.request
from zoneinfo import ZoneInfo

from flask import current_app, has_app_context

from .config import IPINFO_TOKEN, PROXYCHECK_API_KEY
from .db import ip_reputation_cache_col
from .security import utc_now

_vpn_lock = threading.Lock()
_tor_cache: dict = {"ips": set(), "fetched_at": 0.0}
_x4b_cache: dict = {"nets": [], "fetched_at": 0.0}
_mem_ip_cache: dict[str, tuple[float, dict]] = {}
_local_outbound_cache: dict = {"fetched_at": 0.0, "result": None}

_TOR_CACHE_TTL_SEC = 6 * 60 * 60
_MEM_IP_CACHE_TTL_SEC = 5 * 60
_DB_IP_CACHE_TTL_SEC = 60 * 60
_LOCAL_OUTBOUND_TTL_SEC = 10
_VPN_POLICY_VERSION = 3

_SUSPICIOUS_PROXY_HEADERS = (
    "X-Anonymizer",
    "X-Tor-Exit",
)

_KNOWN_VPN_PROVIDERS = (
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
)

_KNOWN_VPN_ASNS = {
    "209103",
    "62371",
    "212238",
    "60068",
    "9009",
    "136787",
    "147049",
    "43350",
    "49981",
    "11878",
    "39351",
    "203020",
    "62240",
    "50673",
    "137409",
    "60781",
    "28753",
    "206092",
    "209854",
    "202422",
    "210247",
    "54104",
}

_BENIGN_PROXYCHECK_TYPES = {
    "hosting",
    "business",
    "education",
    "wireless",
    "residential",
}


def is_public_ip(ip_str: str | None) -> bool:
    if not ip_str or ip_str == "unknown":
        return False
    try:
        ip_obj = ipaddress.ip_address(ip_str)
        return not (
            ip_obj.is_private
            or ip_obj.is_loopback
            or ip_obj.is_link_local
            or ip_obj.is_multicast
            or ip_obj.is_reserved
            or ip_obj.is_unspecified
        )
    except ValueError:
        return False


def _extract_asn_num(val: str | None) -> str:
    m = re.search(r"\b(?:AS)?(\d{2,7})\b", str(val or ""), re.IGNORECASE)
    return m.group(1) if m else ""


def _iana_offset_minutes(tz_name: str | None) -> int | None:
    clean = str(tz_name or "").strip()
    if not clean:
        return None
    try:
        offset = datetime.now(ZoneInfo(clean)).utcoffset()
        return int(offset.total_seconds() // 60) if offset is not None else None
    except Exception:
        return None


_CLOUD_RELAY_SAFE_RE = re.compile(r"\b(apple|icloud|akamai|fastly|cloudflare)\b", re.IGNORECASE)


def _apply_timezone_rule(res: dict, headers=None, browser_timezone: str | None = None) -> dict:
    if res.get("isVpn"):
        return res
    hdrs = headers or {}
    org_text = f"{res.get('provider') or ''} {hdrs.get('X-CF-ASOrg') or ''}".strip()
    if org_text and _CLOUD_RELAY_SAFE_RE.search(org_text):
        return res
    is_hosting = bool(res.get("isHosting"))
    is_mobile = bool(res.get("isMobile"))
    b_tz = str(browser_timezone or "").strip()
    ip_tz = str(res.get("ipTimezone") or hdrs.get("X-CF-Timezone") or "").strip()
    if is_hosting and not is_mobile and b_tz and ip_tz:
        b_off = _iana_offset_minutes(b_tz)
        i_off = _iana_offset_minutes(ip_tz)
        if b_off is not None and i_off is not None:
            raw_diff = abs(b_off - i_off)
            diff = min(raw_diff, 1440 - raw_diff)
            if diff >= 120:
                updated = dict(res)
                updated["isVpn"] = True
                updated["type"] = "VPN/HOSTING"
                updated["reason"] = f"Datacenter/VPN network mismatch (browser {b_tz} vs IP {ip_tz})"
                return updated
    return res


def _matches_vpn_hosting_text(*parts: str | None) -> str | None:
    combined = " ".join(str(p or "") for p in parts).lower()
    if not combined.strip():
        return None
    for kw in _KNOWN_VPN_PROVIDERS:
        if kw in combined:
            return kw
    return None


def _fetch_json(url: str, timeout: float = 3.5) -> dict | None:
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "GreenovationSecurityGuard/1.0",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status == 200:
                return json.loads(resp.read().decode("utf-8"))
    except Exception:
        return None
    return None


def _refresh_tor_exit_nodes_sync() -> set[str]:
    now = time.time()
    try:
        req = urllib.request.Request(
            "https://check.torproject.org/torbulkexitlist",
            headers={"User-Agent": "GreenovationSecurityGuard/1.0"},
        )
        with urllib.request.urlopen(req, timeout=4.0) as resp:
            if resp.status == 200:
                lines = resp.read().decode("utf-8", errors="ignore").splitlines()
                nodes = {line.strip() for line in lines if line.strip() and not line.startswith("#")}
                if nodes:
                    with _vpn_lock:
                        _tor_cache["ips"] = nodes
                        _tor_cache["fetched_at"] = now
                    return nodes
    except Exception:
        pass
    with _vpn_lock:
        return set(_tor_cache["ips"])


def prewarm_tor_exit_nodes() -> None:
    now = time.time()
    with _vpn_lock:
        if _tor_cache["ips"] and (now - _tor_cache["fetched_at"] < _TOR_CACHE_TTL_SEC):
            return
    threading.Thread(target=_refresh_tor_exit_nodes_sync, name="tor-exit-prewarm", daemon=True).start()


def _get_tor_exit_nodes(non_blocking: bool = False) -> set[str]:
    now = time.time()
    with _vpn_lock:
        if _tor_cache["ips"] and (now - _tor_cache["fetched_at"] < _TOR_CACHE_TTL_SEC):
            return set(_tor_cache["ips"])
        cached_ips = set(_tor_cache["ips"])
    if non_blocking:
        prewarm_tor_exit_nodes()
        return cached_ips
    return _refresh_tor_exit_nodes_sync()


def _lookup_proxycheck(ip_str: str) -> dict | None:
    pc_url = f"https://proxycheck.io/v2/{urllib.parse.quote(ip_str)}?vpn=1&asn=1"
    if PROXYCHECK_API_KEY:
        pc_url += f"&key={urllib.parse.quote(PROXYCHECK_API_KEY)}"
    return _fetch_json(pc_url, timeout=1.8)


def _lookup_ipapi(ip_str: str) -> dict | None:
    return _fetch_json(
        f"http://ip-api.com/json/{urllib.parse.quote(ip_str)}?fields=status,country,regionName,city,timezone,isp,org,as,asname,mobile,proxy,hosting",
        timeout=1.8,
    )


def _lookup_ipinfo(ip_str: str) -> dict | None:
    if not IPINFO_TOKEN:
        return None
    return _fetch_json(
        f"https://ipinfo.io/{urllib.parse.quote(ip_str)}?token={urllib.parse.quote(IPINFO_TOKEN)}",
        timeout=1.8,
    )


def _query_providers(ip_str: str) -> dict:
    is_tor = ip_str in _get_tor_exit_nodes(non_blocking=True)
    is_vpn = False
    is_hosting = False
    is_mobile = False
    ip_timezone = ""
    reasons: list[str] = []
    provider_name = ""
    conn_type = "TOR" if is_tor else "RESIDENTIAL"
    country = ""
    city = ""
    responded = False

    if is_tor:
        reasons.append("Tor exit node")

    with ThreadPoolExecutor(max_workers=3) as pool:
        fut_pc = pool.submit(_lookup_proxycheck, ip_str)
        fut_ipapi = pool.submit(_lookup_ipapi, ip_str)
        fut_ipinfo = pool.submit(_lookup_ipinfo, ip_str) if IPINFO_TOKEN else None

        pc_data = fut_pc.result()
        ipapi_data = fut_ipapi.result()
        ii_data = fut_ipinfo.result() if fut_ipinfo else None

    # 1. ProxyCheck.io (VPN / Proxy / Tor / Operator detection)
    if isinstance(pc_data, dict) and pc_data.get("status") in ("ok", "warning"):
        entry = pc_data.get(ip_str)
        if isinstance(entry, dict):
            responded = True
            provider_name = str(entry.get("provider") or entry.get("organisation") or "")
            country = str(entry.get("country") or "")
            city = str(entry.get("city") or "")
            ip_timezone = ip_timezone or str(entry.get("timezone") or "")
            pc_type = str(entry.get("type") or "").strip()
            pc_type_lower = pc_type.lower()
            op_name = (entry.get("operator") or {}).get("name") if isinstance(entry.get("operator"), dict) else ""
            if str(entry.get("proxy") or "").lower() == "yes":
                if pc_type_lower not in _BENIGN_PROXYCHECK_TYPES or bool(op_name):
                    is_vpn = True
                    conn_type = (pc_type or "VPN/PROXY").upper()
                    reasons.append(f"{pc_type or 'VPN/Proxy'} detected" + (f" ({op_name})" if op_name else ""))
                elif pc_type_lower == "hosting":
                    is_hosting = True
            pc_asn = _extract_asn_num(entry.get("asn"))
            if pc_asn in _KNOWN_VPN_ASNS and not is_vpn:
                is_vpn = True
                conn_type = "VPN"
                reasons.append(f"VPN exit ASN (AS{pc_asn})")
            kw_match = _matches_vpn_hosting_text(entry.get("provider"), entry.get("organisation"), op_name)
            if kw_match and not is_vpn:
                is_vpn = True
                conn_type = "VPN"
                reasons.append(f"VPN provider network ({kw_match})")

    # 2. ip-api.com (proxy flag + geo; bare hosting paired with timezone rule to avoid false positives)
    if isinstance(ipapi_data, dict) and ipapi_data.get("status") == "success":
        responded = True
        provider_name = provider_name or str(ipapi_data.get("isp") or ipapi_data.get("org") or "")
        country = country or str(ipapi_data.get("country") or "")
        city = city or str(ipapi_data.get("city") or "")
        ip_timezone = str(ipapi_data.get("timezone") or ip_timezone)
        if ipapi_data.get("hosting"):
            is_hosting = True
        if ipapi_data.get("mobile"):
            is_mobile = True
        if ipapi_data.get("proxy"):
            is_vpn = True
            if conn_type == "RESIDENTIAL":
                conn_type = "VPN/PROXY"
            reasons.append(f"Proxy/VPN flagged ({ipapi_data.get('isp') or 'anonymous proxy'})")
        api_asn = _extract_asn_num(ipapi_data.get("as"))
        if api_asn in _KNOWN_VPN_ASNS and not is_vpn:
            is_vpn = True
            conn_type = "VPN"
            reasons.append(f"VPN exit ASN (AS{api_asn})")
        kw_match = _matches_vpn_hosting_text(ipapi_data.get("isp"), ipapi_data.get("org"), ipapi_data.get("as"), ipapi_data.get("asname"))
        if kw_match and not is_vpn:
            is_vpn = True
            conn_type = "VPN"
            reasons.append(f"Known VPN provider ASN ({kw_match})")

    # 3. Optional IPinfo privacy lookup if token configured (only VPN/Proxy/Tor, not hosting or iCloud relay)
    if isinstance(ii_data, dict):
        responded = True
        country = country or str(ii_data.get("country") or "")
        city = city or str(ii_data.get("city") or "")
        ip_timezone = ip_timezone or str(ii_data.get("timezone") or "")
        privacy = ii_data.get("privacy") if isinstance(ii_data.get("privacy"), dict) else {}
        if privacy.get("vpn") or privacy.get("proxy") or privacy.get("tor"):
            is_vpn = True
            if conn_type == "RESIDENTIAL":
                conn_type = "TOR" if privacy.get("tor") else "VPN"
            reasons.append("IPinfo privacy VPN/Tor match")

    blocked = bool(is_tor or is_vpn)
    location = ", ".join(p for p in (city, country) if p) or "Unknown"
    return {
        "isVpn": blocked,
        "ip": ip_str,
        "type": conn_type if blocked else "RESIDENTIAL",
        "provider": provider_name,
        "reason": "; ".join(dict.fromkeys(reasons)) if reasons else "Clean residential/ISP connection",
        "country": country,
        "city": city,
        "location": location,
        "isHosting": is_hosting,
        "isMobile": is_mobile,
        "ipTimezone": ip_timezone,
        "resolved": responded or is_tor,
        "policyVersion": _VPN_POLICY_VERSION,
    }


def _check_public_ip_cached(ip_str: str) -> dict:
    now_mono = time.time()
    with _vpn_lock:
        cached = _mem_ip_cache.get(ip_str)
        if cached and (now_mono - cached[0] < _MEM_IP_CACHE_TTL_SEC):
            return dict(cached[1])

    try:
        db_doc = ip_reputation_cache_col.find_one({"ip": ip_str}, {"_id": 0})
        if db_doc and isinstance(db_doc.get("result"), dict):
            res = dict(db_doc["result"])
            if res.get("policyVersion") == _VPN_POLICY_VERSION:
                with _vpn_lock:
                    _mem_ip_cache[ip_str] = (now_mono, res)
                return res
    except Exception:
        pass

    res = _query_providers(ip_str)
    if res.get("resolved"):
        with _vpn_lock:
            _mem_ip_cache[ip_str] = (now_mono, res)
        try:
            ip_reputation_cache_col.update_one(
                {"ip": ip_str},
                {
                    "$set": {
                        "ip": ip_str,
                        "result": res,
                        "expires_at": utc_now() + timedelta(seconds=_DB_IP_CACHE_TTL_SEC),
                    }
                },
                upsert=True,
            )
        except Exception:
            pass
    return res


def _check_local_dev_outbound_ip() -> dict | None:
    if has_app_context() and current_app.testing:
        return None
    if os.environ.get("DISABLE_LOCAL_OUTBOUND_VPN_CHECK") == "1":
        return None

    now = time.time()
    with _vpn_lock:
        if _local_outbound_cache["result"] and (now - _local_outbound_cache["fetched_at"] < _LOCAL_OUTBOUND_TTL_SEC):
            return dict(_local_outbound_cache["result"])

    self_ip_info = _fetch_json("http://ip-api.com/json/?fields=status,query", timeout=2.5)
    public_ip = str((self_ip_info or {}).get("query") or "").strip()
    if not is_public_ip(public_ip):
        return None

    res = _check_public_ip_cached(public_ip)
    with _vpn_lock:
        _local_outbound_cache["fetched_at"] = now
        _local_outbound_cache["result"] = dict(res)
    return res


def check_vpn_or_proxy(client_ip: str, headers=None, browser_timezone: str | None = None) -> dict:
    hdrs = headers or {}

    for header_name in _SUSPICIOUS_PROXY_HEADERS:
        if hdrs.get(header_name):
            return {
                "isVpn": True,
                "ip": client_ip,
                "type": "PROXY",
                "provider": header_name,
                "reason": f"Proxy header detected ({header_name})",
                "country": "",
                "city": "",
                "location": "Unknown",
            }

    if str(hdrs.get("CF-IPCountry") or "").strip().upper() == "T1":
        return {
            "isVpn": True,
            "ip": client_ip,
            "type": "TOR",
            "provider": "Tor",
            "reason": "Tor exit node detected (CF T1)",
            "country": "T1",
            "city": "",
            "location": "Tor",
        }

    cf_asn = str(hdrs.get("X-CF-ASN") or "").strip()
    cf_asn_num = _extract_asn_num(cf_asn)
    cf_asorg = str(hdrs.get("X-CF-ASOrg") or "").strip()
    if cf_asn_num in _KNOWN_VPN_ASNS:
        return {
            "isVpn": True,
            "ip": client_ip,
            "type": "VPN/HOSTING",
            "provider": cf_asorg or cf_asn,
            "reason": f"VPN/datacenter exit ASN detected via edge (AS{cf_asn_num})",
            "country": str(hdrs.get("CF-IPCountry") or ""),
            "city": str(hdrs.get("CF-IPCity") or ""),
            "location": ", ".join(p for p in (hdrs.get("CF-IPCity"), hdrs.get("CF-IPCountry")) if p) or "Unknown",
        }

    cf_kw = _matches_vpn_hosting_text(cf_asorg, cf_asn)
    if cf_kw:
        return {
            "isVpn": True,
            "ip": client_ip,
            "type": "VPN/HOSTING",
            "provider": cf_asorg or cf_asn,
            "reason": f"VPN/hosting network detected via edge ASN ({cf_asorg or cf_kw})",
            "country": str(hdrs.get("CF-IPCountry") or ""),
            "city": str(hdrs.get("CF-IPCity") or ""),
            "location": ", ".join(p for p in (hdrs.get("CF-IPCity"), hdrs.get("CF-IPCountry")) if p) or "Unknown",
        }

    if is_public_ip(client_ip):
        return _apply_timezone_rule(_check_public_ip_cached(client_ip), hdrs, browser_timezone)

    local_res = _check_local_dev_outbound_ip()
    if local_res:
        return local_res

    return {
        "isVpn": False,
        "ip": client_ip,
        "type": "LOCAL",
        "provider": "Local Loopback",
        "reason": "Local/private network address",
        "country": "",
        "city": "",
        "location": "Local",
    }


def evaluate_timezone_mismatch(
    browser_timezone: str | None,
    ip_timezone: str | None,
    ip_country: str | None = "",
    min_diff_minutes: int = 120,
) -> dict:
    b_tz = str(browser_timezone or "").strip()[:120]
    i_tz = str(ip_timezone or "").strip()[:120]
    c_name = str(ip_country or "").strip()[:80]
    if not b_tz or not i_tz:
        return {
            "timezoneMismatch": False,
            "browserTimezone": b_tz,
            "ipTimezone": i_tz,
            "offsetDiffMinutes": None,
            "reviewFlag": "",
            "reviewReason": "",
        }
    b_off = _iana_offset_minutes(b_tz)
    i_off = _iana_offset_minutes(i_tz)
    if b_off is None or i_off is None:
        return {
            "timezoneMismatch": False,
            "browserTimezone": b_tz,
            "ipTimezone": i_tz,
            "offsetDiffMinutes": None,
            "reviewFlag": "",
            "reviewReason": "",
        }
    raw_diff = abs(b_off - i_off)
    diff = min(raw_diff, 1440 - raw_diff)
    if diff >= min_diff_minutes:
        hours_str = f"{diff / 60:.1f}".rstrip("0").rstrip(".")
        ip_label = f"{i_tz} / {c_name}" if c_name and c_name != "Unknown" else i_tz
        return {
            "timezoneMismatch": True,
            "browserTimezone": b_tz,
            "ipTimezone": i_tz,
            "offsetDiffMinutes": diff,
            "reviewFlag": "TIMEZONE_MISMATCH",
            "reviewReason": f"Browser timezone ({b_tz}) differs from IP timezone ({ip_label}) by {hours_str}h",
        }
    return {
        "timezoneMismatch": False,
        "browserTimezone": b_tz,
        "ipTimezone": i_tz,
        "offsetDiffMinutes": diff,
        "reviewFlag": "",
        "reviewReason": "",
    }


def lookup_ip_geo(client_ip: str, headers=None) -> dict:
    hdrs = headers or {}
    hdr_city = str(hdrs.get("CF-IPCity") or hdrs.get("X-Vercel-IP-City") or "").strip()
    hdr_country = str(hdrs.get("CF-IPCountry") or hdrs.get("X-Country") or "").strip()
    hdr_tz = str(hdrs.get("X-CF-Timezone") or "").strip()

    country = ""
    city = ""
    ip_timezone = ""
    if is_public_ip(client_ip):
        geo_res = _check_public_ip_cached(client_ip)
        country = str(geo_res.get("country") or "").strip()
        city = str(geo_res.get("city") or "").strip()
        ip_timezone = str(geo_res.get("ipTimezone") or "").strip()
    elif client_ip not in ("unknown", ""):
        local_res = _check_local_dev_outbound_ip()
        if local_res:
            country = str(local_res.get("country") or "").strip()
            city = str(local_res.get("city") or "").strip()
            ip_timezone = str(local_res.get("ipTimezone") or "").strip()

    final_country = country or hdr_country or "Unknown"
    final_city = city or hdr_city
    final_tz = ip_timezone or hdr_tz
    location = ", ".join(p for p in (final_city, final_country) if p and p != "Unknown") or "Unknown"
    return {
        "ip": client_ip,
        "country": final_country[:80],
        "city": final_city[:80],
        "location": location[:160],
        "ipTimezone": final_tz[:120],
    }


def _get_x4bnet_vpn_cidrs() -> list:
    now = time.time()
    with _vpn_lock:
        if _x4b_cache["nets"] and (now - _x4b_cache["fetched_at"] < _TOR_CACHE_TTL_SEC):
            return list(_x4b_cache["nets"])
        cached_nets = list(_x4b_cache["nets"])
    try:
        req = urllib.request.Request(
            "https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/vpn/ipv4.txt",
            headers={"User-Agent": "GreenovationSecurityGuard/1.0"},
        )
        with urllib.request.urlopen(req, timeout=8.0) as resp:
            if resp.status == 200:
                lines = resp.read().decode("utf-8", errors="ignore").splitlines()
                nets = [ipaddress.ip_network(ln.strip()) for ln in lines if ln.strip() and not ln.startswith("#")]
                if nets:
                    with _vpn_lock:
                        _x4b_cache["nets"] = nets
                        _x4b_cache["fetched_at"] = now
                    return nets
    except Exception:
        pass
    return cached_nets


def _batch_lookup_ipapi(ips: list[str]) -> dict[str, dict]:
    result_map: dict[str, dict] = {}
    for i in range(0, len(ips), 100):
        chunk = ips[i : i + 100]
        payload = json.dumps(
            [
                {
                    "query": ip,
                    "fields": "status,query,country,countryCode,timezone,isp,org,as,asname,mobile,proxy,hosting",
                }
                for ip in chunk
            ]
        ).encode("utf-8")
        req = urllib.request.Request(
            "http://ip-api.com/batch",
            data=payload,
            headers={"Content-Type": "application/json", "User-Agent": "GreenovationAudit/1.0"},
        )
        for attempt in range(2):
            try:
                with urllib.request.urlopen(req, timeout=12.0) as resp:
                    if resp.status == 200:
                        items = json.loads(resp.read().decode("utf-8"))
                        for item in items:
                            if isinstance(item, dict) and item.get("query"):
                                result_map[item["query"]] = item
                        break
            except Exception:
                if attempt == 0:
                    time.sleep(1.5)
        if i + 100 < len(ips):
            time.sleep(0.4)
    return result_map


def run_strict_submission_audit(docs: list[dict], name_field_label: str | None = None) -> dict:
    """Audit submissions (sorted ascending by submittedAt) for duplicate IPs, duplicate names, and VPN/proxy/Tor/CIDR signals."""
    ordered = sorted(docs, key=lambda d: str(d.get("submittedAt") or ""))

    # Determine primary name field label
    resolved_name_key = str(name_field_label or "").strip()
    if not resolved_name_key:
        for d in ordered[:50]:
            ans = d.get("answers") or {}
            if "Full Name" in ans:
                resolved_name_key = "Full Name"
                break
            match = next((k for k in ans.keys() if "name" in str(k).lower()), "")
            if match:
                resolved_name_key = match
                break

    # 1. Duplicate IP groups
    ip_buckets: dict[str, list[dict]] = {}
    for d in ordered:
        ip = str(d.get("ip") or "").strip()
        if ip and ip != "unknown":
            ip_buckets.setdefault(ip, []).append(d)

    duplicate_ip_groups = []
    dup_ip_ids: list[str] = []
    for ip, grp in sorted(ip_buckets.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        if len(grp) <= 1:
            continue
        keep = grp[0]
        extras = grp[1:]
        dup_ip_ids.extend(str(x.get("id") or "") for x in extras if x.get("id"))
        duplicate_ip_groups.append(
            {
                "ip": ip,
                "count": len(grp),
                "keep": {
                    "id": keep.get("id", ""),
                    "submittedAt": keep.get("submittedAt", ""),
                    "name": str((keep.get("answers") or {}).get(resolved_name_key) or "") if resolved_name_key else "",
                    "country": keep.get("country", "Unknown"),
                },
                "duplicates": [
                    {
                        "id": x.get("id", ""),
                        "submittedAt": x.get("submittedAt", ""),
                        "name": str((x.get("answers") or {}).get(resolved_name_key) or "") if resolved_name_key else "",
                        "country": x.get("country", "Unknown"),
                    }
                    for x in extras
                ],
            }
        )

    # 2. Duplicate normalized name groups
    duplicate_name_groups = []
    dup_name_ids: list[str] = []
    if resolved_name_key:
        name_buckets: dict[str, list[dict]] = {}
        for d in ordered:
            raw_name = str((d.get("answers") or {}).get(resolved_name_key) or "")
            norm = re.sub(r"\s+", " ", raw_name.strip()).lower()
            if norm:
                name_buckets.setdefault(norm, []).append(d)
        for norm, grp in sorted(name_buckets.items(), key=lambda kv: (-len(kv[1]), kv[0])):
            if len(grp) <= 1:
                continue
            keep = grp[0]
            extras = grp[1:]
            dup_name_ids.extend(str(x.get("id") or "") for x in extras if x.get("id"))
            duplicate_name_groups.append(
                {
                    "normalizedName": norm,
                    "count": len(grp),
                    "keep": {
                        "id": keep.get("id", ""),
                        "submittedAt": keep.get("submittedAt", ""),
                        "rawName": str((keep.get("answers") or {}).get(resolved_name_key) or ""),
                        "ip": keep.get("ip", "unknown"),
                        "country": keep.get("country", "Unknown"),
                    },
                    "duplicates": [
                        {
                            "id": x.get("id", ""),
                            "submittedAt": x.get("submittedAt", ""),
                            "rawName": str((x.get("answers") or {}).get(resolved_name_key) or ""),
                            "ip": x.get("ip", "unknown"),
                            "country": x.get("country", "Unknown"),
                        }
                        for x in extras
                    ],
                }
            )

    # 3. Strict VPN / Proxy / Tor / X4BNet CIDR / ASN / ProxyCheck foreign check
    tor_nodes = _get_tor_exit_nodes(non_blocking=False)
    x4b_nets = _get_x4bnet_vpn_cidrs()
    unique_public_ips = sorted(
        {str(d.get("ip") or "").strip() for d in ordered if is_public_ip(str(d.get("ip") or "").strip())}
    )
    ipapi_map = _batch_lookup_ipapi(unique_public_ips) if unique_public_ips else {}

    vpn_hits = []
    hosting_review_hits = []
    foreign_candidates = []
    tz_mismatch_count = 0

    for d in ordered:
        ip = str(d.get("ip") or "").strip()
        info = ipapi_map.get(ip, {})
        country = str(info.get("country") or d.get("country") or "Unknown")
        isp = str(info.get("isp") or "")
        org = str(info.get("org") or "")
        as_s = str(info.get("as") or "")
        asname = str(info.get("asname") or "")
        asn_num = _extract_asn_num(as_s)
        is_proxy = bool(info.get("proxy"))
        is_host = bool(info.get("hosting"))
        is_mobile = bool(info.get("mobile"))
        is_safe_relay = bool(_CLOUD_RELAY_SAFE_RE.search(f"{isp} {org} {as_s}"))
        in_tor = ip in tor_nodes
        in_x4b = False
        try:
            ip_obj = ipaddress.ip_address(ip)
            in_x4b = (ip_obj.version == 4) and any(ip_obj in n for n in x4b_nets)
        except ValueError:
            pass
        kw = _matches_vpn_hosting_text(isp, org, as_s, asname)
        name_val = str((d.get("answers") or {}).get(resolved_name_key) or "") if resolved_name_key else ""

        if d.get("timezoneMismatch") or d.get("reviewFlag"):
            tz_mismatch_count += 1

        reasons: list[str] = []
        if in_tor:
            reasons.append("Tor exit node")
        if in_x4b:
            reasons.append("X4BNet VPN CIDR")
        if is_proxy:
            reasons.append("ip-api proxy=True")
        if asn_num in _KNOWN_VPN_ASNS:
            reasons.append(f"VPN exit ASN (AS{asn_num})")
        if kw:
            reasons.append(f"VPN keyword ({kw})")

        if reasons:
            vpn_hits.append(
                {
                    "id": d.get("id", ""),
                    "submittedAt": d.get("submittedAt", ""),
                    "ip": ip,
                    "country": country,
                    "isp": isp or org or as_s,
                    "name": name_val,
                    "reason": "; ".join(dict.fromkeys(reasons)),
                }
            )
        else:
            if is_host and not is_safe_relay:
                hosting_review_hits.append(
                    {
                        "id": d.get("id", ""),
                        "submittedAt": d.get("submittedAt", ""),
                        "ip": ip,
                        "country": country,
                        "isp": isp or org or as_s,
                        "name": name_val,
                        "mobile": is_mobile,
                        "reason": "Hosting/datacenter IP (proxy=False)",
                    }
                )
            if country not in ("India", "IN", "Unknown") and is_public_ip(ip):
                foreign_candidates.append((d, ip, country, isp or org, name_val))

    # Spot-check non-India IPs individually via ProxyCheck.io (max 25 per audit for speed & quota safety)
    foreign_checked = 0
    for d, ip, country, isp_org, name_val in foreign_candidates[:25]:
        pc_data = _lookup_proxycheck(ip)
        foreign_checked += 1
        if isinstance(pc_data, dict) and pc_data.get("status") in ("ok", "warning"):
            entry = pc_data.get(ip)
            if isinstance(entry, dict):
                pc_type = str(entry.get("type") or "").strip()
                pc_type_lower = pc_type.lower()
                op_name = (entry.get("operator") or {}).get("name") if isinstance(entry.get("operator"), dict) else ""
                if str(entry.get("proxy") or "").lower() == "yes" and (pc_type_lower != "hosting" or bool(op_name)):
                    vpn_hits.append(
                        {
                            "id": d.get("id", ""),
                            "submittedAt": d.get("submittedAt", ""),
                            "ip": ip,
                            "country": country,
                            "isp": str(entry.get("provider") or entry.get("organisation") or isp_org),
                            "name": name_val,
                            "reason": f"ProxyCheck {pc_type or 'Proxy'}" + (f" ({op_name})" if op_name else ""),
                        }
                    )

    vpn_ids = sorted({h["id"] for h in vpn_hits if h.get("id")})
    return {
        "totalScanned": len(ordered),
        "uniqueIps": len(unique_public_ips),
        "ipApiResolved": len(ipapi_map),
        "torNodesLoaded": len(tor_nodes),
        "x4bCidrsLoaded": len(x4b_nets),
        "nameFieldUsed": resolved_name_key,
        "foreignCheckedCount": foreign_checked,
        "timezoneMismatchCount": tz_mismatch_count,
        "duplicateIpGroups": duplicate_ip_groups,
        "duplicateNameGroups": duplicate_name_groups,
        "vpnHits": vpn_hits,
        "hostingReviewHits": hosting_review_hits,
        "removableVpnIds": vpn_ids,
        "removableDupIpIds": sorted(set(dup_ip_ids)),
        "removableDupNameIds": sorted(set(dup_name_ids)),
        "summary": {
            "dupIpGroups": len(duplicate_ip_groups),
            "dupIpExtras": len(dup_ip_ids),
            "dupNameGroups": len(duplicate_name_groups),
            "dupNameExtras": len(dup_name_ids),
            "vpnCount": len(vpn_ids),
            "hostingReviewCount": len(hosting_review_hits),
        },
    }

