import hashlib
import json
import re
import secrets
import time
import urllib.parse
import urllib.request
from datetime import timedelta, timezone

from flask import request

from .config import (
    FORM_CHALLENGE_TTL_SEC,
    FORM_SESSION_TTL_SEC,
    TURNSTILE_SECRET_KEY,
    TURNSTILE_SITE_KEY,
)
from .db import (
    event_submissions_col,
    form_challenges_col,
    form_sessions_col,
    read_data_file,
    submission_logs_col,
    submissions_col,
)
from .deploy import read_collection_for_request
from .security import sha256_hex, utc_now
from .vpn_check import is_public_ip

_TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"

_BOT_UA_RE = re.compile(
    r"(curl/|wget/|python-requests|python-urllib|python/|aiohttp|httpx|httpie|scrapy|"
    r"go-http-client|java/|okhttp|axios/|node-fetch|undici|postmanruntime|insomnia|"
    r"headlesschrome|phantomjs|slimerjs|puppeteer|playwright|selenium|webdriver|"
    r"libwww-perl|nikto|sqlmap|\bbot\b|\bspider\b|\bcrawler\b)",
    re.IGNORECASE,
)


def is_suspicious_user_agent(ua: str | None) -> tuple[bool, str]:
    clean = str(ua or "").strip()
    if len(clean) < 12:
        return True, "Missing or invalid browser User-Agent."
    if _BOT_UA_RE.search(clean):
        return True, "Automated bot or script User-Agent blocked."
    return False, ""


def verify_turnstile_token(ts_token: str, client_ip: str) -> tuple[bool, str]:
    if not TURNSTILE_SECRET_KEY:
        return False, "Authentication secret key is not configured on the backend."
    clean_tok = str(ts_token or "").strip()
    if not clean_tok:
        return False, "Please complete authentication verification."

    form_data: dict[str, str] = {
        "secret": TURNSTILE_SECRET_KEY,
        "response": clean_tok,
    }
    if is_public_ip(client_ip):
        form_data["remoteip"] = client_ip

    req = urllib.request.Request(
        _TURNSTILE_VERIFY_URL,
        data=urllib.parse.urlencode(form_data).encode("utf-8"),
        headers={
            "Content-Type": "application/x-www-form-urlencoded",
            "User-Agent": "GreenovationSecurityGuard/1.0",
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=5) as resp:
            result = json.loads(resp.read().decode("utf-8"))
    except Exception as err:
        return False, f"Authentication verification request failed: {err}"

    if result.get("success") is True:
        return True, ""

    codes = ", ".join(result.get("error-codes") or []) or "invalid-input-response"
    return False, f"Authentication check failed ({codes}). Please try again."


def create_form_challenge(client_ip: str, user_agent: str, scope: str = "general") -> dict:
    challenge_id = secrets.token_urlsafe(18)
    pow_prefix = secrets.token_hex(8)
    pow_difficulty = 3
    now = utc_now()
    expires_at = now + timedelta(seconds=FORM_CHALLENGE_TTL_SEC)

    form_challenges_col.insert_one(
        {
            "challenge_id": challenge_id,
            "scope": str(scope or "general")[:120],
            "ip": client_ip,
            "ua_hash": sha256_hex(user_agent),
            "pow_prefix": pow_prefix,
            "pow_difficulty": pow_difficulty,
            "issued_at": now,
            "expires_at": expires_at,
        }
    )

    return {
        "challengeId": challenge_id,
        "mode": "turnstile",
        "siteKey": TURNSTILE_SITE_KEY,
        "pow": {"prefix": pow_prefix, "difficulty": pow_difficulty},
        "expiresInSeconds": FORM_CHALLENGE_TTL_SEC,
    }


def verify_form_challenge(
    challenge_id: str,
    turnstile_token: str,
    honeypot: str,
    telemetry: dict | None,
    client_ip: str,
    user_agent: str,
    pow_nonce: str = "",
    solve_ms: int | float = 0,
) -> tuple[int, dict]:
    if honeypot:
        if challenge_id:
            form_challenges_col.delete_one({"challenge_id": challenge_id})
        return 403, {"error": "Automated bot activity detected (honeypot triggered).", "code": "BOT_DETECTED"}

    if not isinstance(telemetry, dict):
        return 403, {"error": "Browser verification telemetry required.", "code": "BOT_DETECTED"}

    if telemetry.get("webdriver") is True:
        if challenge_id:
            form_challenges_col.delete_one({"challenge_id": challenge_id})
        return 403, {"error": "Automated headless browser detected and blocked.", "code": "BOT_DETECTED"}

    try:
        screen_w = int(telemetry.get("screenWidth") or 0)
        screen_h = int(telemetry.get("screenHeight") or 0)
        lang_cnt = int(telemetry.get("languagesCount") or 0)
    except (TypeError, ValueError):
        return 403, {"error": "Malformed verification telemetry.", "code": "BOT_DETECTED"}

    if screen_w <= 0 or screen_h <= 0 or lang_cnt <= 0:
        return 403, {"error": "Invalid browser viewport or locale environment.", "code": "BOT_DETECTED"}

    doc = form_challenges_col.find_one({"challenge_id": str(challenge_id or "").strip()})
    if not doc:
        return 400, {"error": "Verification challenge expired or invalid. Please retry.", "code": "CHALLENGE_INVALID"}

    now = utc_now()
    expires_at = doc.get("expires_at")
    if expires_at is not None:
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        if now > expires_at:
            form_challenges_col.delete_one({"_id": doc["_id"]})
            return 400, {"error": "Verification challenge expired. Please retry.", "code": "CHALLENGE_EXPIRED"}

    # Bind on browser User-Agent hash (phones on 4G/5G Happy Eyeballs frequently swap IPv4/IPv6 between calls)
    if doc.get("ua_hash") != sha256_hex(user_agent):
        form_challenges_col.delete_one({"_id": doc["_id"]})
        return 403, {"error": "Challenge browser mismatch. Please refresh verification.", "code": "BOT_DETECTED"}

    clean_ts = str(turnstile_token or "").strip()
    clean_nonce = str(pow_nonce or "").strip()
    if clean_ts:
        ok_ts, ts_err = verify_turnstile_token(clean_ts, client_ip)
        if not ok_ts:
            return 403, {"error": ts_err, "code": "TURNSTILE_FAILED"}
    elif clean_nonce and doc.get("pow_prefix"):
        diff = max(2, int(doc.get("pow_difficulty") or 3))
        digest = hashlib.sha256(f"{doc['pow_prefix']}:{clean_nonce}".encode("utf-8")).hexdigest()
        if not digest.startswith("0" * diff):
            return 403, {"error": "Device verification check failed. Please retry.", "code": "POW_FAILED"}
        try:
            if float(solve_ms or 0) < 350:
                return 403, {"error": "Verification completed too rapidly. Please retry.", "code": "BOT_DETECTED"}
        except (TypeError, ValueError):
            pass
    else:
        return 403, {"error": "Please complete authentication verification.", "code": "TURNSTILE_FAILED"}

    # Passed Turnstile & bot checks -> consume challenge & issue 30-min session token
    form_challenges_col.delete_one({"_id": doc["_id"]})
    raw_token = secrets.token_urlsafe(36)
    session_expires = now + timedelta(seconds=FORM_SESSION_TTL_SEC)
    form_sessions_col.insert_one(
        {
            "token_hash": sha256_hex(raw_token),
            "ip": client_ip,
            "ua_hash": sha256_hex(user_agent),
            "created_at": now,
            "last_seen_at": now,
            "expires_at": session_expires,
            "terminated": False,
        }
    )

    return 200, {
        "success": True,
        "token": raw_token,
        "expiresAt": int(session_expires.timestamp() * 1000),
        "ttlSeconds": FORM_SESSION_TTL_SEC,
        "message": "Authentication verified. 30-minute session active.",
    }


def get_submission_token_from_request(body: dict | None = None) -> str | None:
    hdr_token = str(request.headers.get("X-Submission-Token") or "").strip()
    if hdr_token:
        return hdr_token
    if isinstance(body, dict) and body.get("sessionToken"):
        return str(body["sessionToken"]).strip()
    return None


def validate_form_session(raw_token: str | None, client_ip: str, user_agent: str) -> tuple[dict | None, str]:
    if not raw_token:
        return None, "Authentication required before submitting. Please complete authentication."

    doc = form_sessions_col.find_one({"token_hash": sha256_hex(raw_token)})
    if not doc or doc.get("terminated"):
        return None, "Verification session expired or terminated. Please re-authenticate."

    now = utc_now()
    expires_at = doc.get("expires_at")
    if expires_at is not None:
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        if now > expires_at:
            form_sessions_col.delete_one({"_id": doc["_id"]})
            return None, "Your 30-minute verification session has expired. Please re-authenticate."

    if doc.get("ua_hash") != sha256_hex(user_agent):
        return None, "Session browser mismatch. Please verify again."

    form_sessions_col.update_one({"_id": doc["_id"]}, {"$set": {"last_seen_at": now}})
    return doc, ""


def terminate_form_session(raw_token: str | None) -> bool:
    if not raw_token:
        return False
    res = form_sessions_col.delete_one({"token_hash": sha256_hex(raw_token)})
    return res.deleted_count > 0


def get_form_policy(scope: str | None) -> dict:
    clean_scope = str(scope or "").strip()
    if clean_scope == "recruitment":
        cfg = read_collection_for_request("site_config") or {}
        rec = cfg.get("recruitment") or {}
        return {
            "scope": "recruitment",
            "exists": True,
            "isOpen": bool(rec.get("isOpen")),
            "isPast": False,
            "oneSubmissionPerIp": bool(rec.get("oneSubmissionPerIp")),
            "blockVpn": bool(rec.get("blockVpn")),
            "formFields": rec.get("formFields") or [],
        }

    if clean_scope.startswith("events:"):
        event_id = clean_scope.split(":", 1)[1]
        events = read_collection_for_request("events", expected_id=event_id) or []
        ev_list = events if isinstance(events, list) else (events.get("events") or [])
        ev = next((e for e in ev_list if isinstance(e, dict) and e.get("id") == event_id), None)
        is_past = False
        if ev and ev.get("endTime") not in (None, ""):
            end_ts = float(ev["endTime"])
            end_sec = end_ts / 1000.0 if end_ts > 10_000_000_000 else end_ts
            is_past = time.time() > end_sec
        fc = (ev or {}).get("formConfig") or {}
        return {
            "scope": clean_scope,
            "exists": bool(ev),
            "isOpen": bool(ev and ev.get("hasForm") and not is_past),
            "isPast": is_past,
            "oneSubmissionPerIp": bool(fc.get("oneSubmissionPerIp")),
            "blockVpn": bool(fc.get("blockVpn")),
            "formFields": fc.get("formFields") or [],
            "event": ev,
        }

    return {
        "scope": clean_scope or "general",
        "exists": True,
        "isOpen": True,
        "isPast": False,
        "oneSubmissionPerIp": False,
        "blockVpn": False,
        "formFields": [],
    }


def has_ip_submitted(scope: str, client_ip: str) -> bool:
    clean_scope = str(scope or "").strip()
    if not client_ip or client_ip == "unknown":
        return False
    if clean_scope == "recruitment":
        if submissions_col.find_one({"ip": client_ip}, {"_id": 1}):
            return True
        if submission_logs_col.find_one({"scope": "recruitment", "ip": client_ip}, {"_id": 1}):
            return True
        return False
    if clean_scope.startswith("events:"):
        event_id = clean_scope.split(":", 1)[1]
        if event_submissions_col.find_one({"eventId": event_id, "ip": client_ip}, {"_id": 1}):
            return True
        if submission_logs_col.find_one({"scope": clean_scope, "ip": client_ip}, {"_id": 1}):
            return True
        return False
    return False
