import ipaddress
import json
import os
import threading
import time
import urllib.parse
import urllib.request
from datetime import timedelta

from flask import current_app, has_app_context

from .config import IPINFO_TOKEN, PROXYCHECK_API_KEY
from .db import ip_reputation_cache_col
from .security import utc_now

_vpn_lock = threading.Lock()
_tor_cache: dict = {"ips": set(), "fetched_at": 0.0}
_mem_ip_cache: dict[str, tuple[float, dict]] = {}
_local_outbound_cache: dict = {"fetched_at": 0.0, "result": None}

_TOR_CACHE_TTL_SEC = 6 * 60 * 60
_MEM_IP_CACHE_TTL_SEC = 5 * 60
_DB_IP_CACHE_TTL_SEC = 60 * 60
_LOCAL_OUTBOUND_TTL_SEC = 10

_SUSPICIOUS_PROXY_HEADERS = (
    "Proxy-Connection",
    "X-Proxy-ID",
    "X-Anonymizer",
    "X-Tor-Exit",
)

_VPN_HOSTING_KEYWORDS = (
    "mullvad",
    "nordvpn",
    "protonvpn",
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
    "cloudflare warp",
    "m247",
    "datacamp",
    "choopa",
    "vultr",
    "digitalocean",
    "hetzner",
    "linode",
    "akamai connected cloud",
    "ovh",
    "contabo",
    "leaseweb",
    "packethub",
    "tzulo",
    "serverel",
    "njalla",
    "scaleway",
    "amazon data services",
    "amazon technologies",
    "google cloud",
    "oracle cloud",
    "microsoft azure",
)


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


def _matches_vpn_hosting_text(*parts: str | None) -> str | None:
    combined = " ".join(str(p or "") for p in parts).lower()
    if not combined.strip():
        return None
    for kw in _VPN_HOSTING_KEYWORDS:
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


def _get_tor_exit_nodes() -> set[str]:
    now = time.time()
    with _vpn_lock:
        if _tor_cache["ips"] and (now - _tor_cache["fetched_at"] < _TOR_CACHE_TTL_SEC):
            return _tor_cache["ips"]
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


def _query_providers(ip_str: str) -> dict:
    is_tor = ip_str in _get_tor_exit_nodes()
    is_vpn = False
    is_hosting = False
    reasons: list[str] = []
    provider_name = ""
    conn_type = "TOR" if is_tor else "RESIDENTIAL"
    country = ""
    city = ""
    responded = False

    if is_tor:
        reasons.append("Tor exit node")

    # 1. ProxyCheck.io (VPN / Proxy / Tor / Operator detection)
    pc_url = f"https://proxycheck.io/v2/{urllib.parse.quote(ip_str)}?vpn=1&asn=1"
    if PROXYCHECK_API_KEY:
        pc_url += f"&key={urllib.parse.quote(PROXYCHECK_API_KEY)}"
    pc_data = _fetch_json(pc_url, timeout=3.5)
    if isinstance(pc_data, dict) and pc_data.get("status") in ("ok", "warning"):
        entry = pc_data.get(ip_str)
        if isinstance(entry, dict):
            responded = True
            provider_name = str(entry.get("provider") or entry.get("organisation") or "")
            country = str(entry.get("country") or "")
            city = str(entry.get("city") or "")
            if str(entry.get("proxy") or "").lower() == "yes":
                is_vpn = True
                pc_type = str(entry.get("type") or "VPN/Proxy")
                conn_type = pc_type.upper()
                op_name = (entry.get("operator") or {}).get("name") if isinstance(entry.get("operator"), dict) else ""
                reasons.append(f"{pc_type} detected" + (f" ({op_name})" if op_name else ""))
            kw_match = _matches_vpn_hosting_text(entry.get("provider"), entry.get("organisation"), entry.get("asn"))
            if kw_match and not is_vpn:
                is_hosting = True
                conn_type = "HOSTING"
                reasons.append(f"VPN/datacenter network ({kw_match})")

    # 2. ip-api.com (proxy & hosting flags + geo)
    ipapi_data = _fetch_json(
        f"http://ip-api.com/json/{urllib.parse.quote(ip_str)}?fields=status,country,regionName,city,isp,org,as,asname,mobile,proxy,hosting",
        timeout=3.5,
    )
    if isinstance(ipapi_data, dict) and ipapi_data.get("status") == "success":
        responded = True
        provider_name = provider_name or str(ipapi_data.get("isp") or ipapi_data.get("org") or "")
        country = country or str(ipapi_data.get("country") or "")
        city = city or str(ipapi_data.get("city") or "")
        if ipapi_data.get("proxy"):
            is_vpn = True
            if conn_type == "RESIDENTIAL":
                conn_type = "VPN/PROXY"
            reasons.append(f"Proxy/VPN flagged ({ipapi_data.get('isp') or 'anonymous proxy'})")
        if ipapi_data.get("hosting") and not ipapi_data.get("mobile"):
            is_hosting = True
            if conn_type == "RESIDENTIAL":
                conn_type = "HOSTING"
            reasons.append(f"Datacenter/hosting IP ({ipapi_data.get('org') or ipapi_data.get('isp') or 'cloud'})")
        kw_match = _matches_vpn_hosting_text(ipapi_data.get("isp"), ipapi_data.get("org"), ipapi_data.get("as"))
        if kw_match and not is_vpn and not is_hosting:
            is_hosting = True
            conn_type = "HOSTING"
            reasons.append(f"Known VPN/cloud ASN ({kw_match})")

    # 3. Optional IPinfo privacy lookup if token configured
    if IPINFO_TOKEN:
        ii_data = _fetch_json(
            f"https://ipinfo.io/{urllib.parse.quote(ip_str)}?token={urllib.parse.quote(IPINFO_TOKEN)}",
            timeout=3.5,
        )
        if isinstance(ii_data, dict):
            responded = True
            privacy = ii_data.get("privacy") if isinstance(ii_data.get("privacy"), dict) else {}
            if privacy.get("vpn") or privacy.get("proxy") or privacy.get("tor") or privacy.get("relay"):
                is_vpn = True
                if conn_type == "RESIDENTIAL":
                    conn_type = "VPN"
                reasons.append("IPinfo privacy/VPN match")
            elif privacy.get("hosting"):
                is_hosting = True
                if conn_type == "RESIDENTIAL":
                    conn_type = "HOSTING"
                reasons.append("IPinfo hosting match")

    blocked = bool(is_tor or is_vpn or is_hosting)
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
        "resolved": responded or is_tor,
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


def check_vpn_or_proxy(client_ip: str, headers=None) -> dict:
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

    cf_asn = str(hdrs.get("X-CF-ASN") or "").strip()
    cf_asorg = str(hdrs.get("X-CF-ASOrg") or "").strip()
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
        return _check_public_ip_cached(client_ip)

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

