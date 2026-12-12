import base64
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import smtplib
import threading
import time
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage

from flask import Response, make_response, request

from .config import (
    DEFAULT_ALLOWED_ORIGINS,
    FERNET,
    IS_PROD,
    LOCALHOST_ORIGIN_RE,
    SESSION_TTL_SEC,
    SMTP_FROM,
    SMTP_HOST,
    SMTP_PASS,
    SMTP_PORT,
    SMTP_USER,
    TURNSTILE_SECRET_KEY,
    _KEY_BYTES,
)
from .db import sessions_col, users_col

_rate_lock = threading.Lock()
_rate_limit_map: dict[str, list[float]] = {}


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def hash_password(password: str, salt_hex: str | None = None) -> tuple[str, str]:
    salt = bytes.fromhex(salt_hex) if salt_hex else os.urandom(16)
    digest = hashlib.scrypt(password.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=64)
    return salt.hex(), digest.hex()


def verify_password(password: str, salt_hex: str, expected_hash_hex: str) -> bool:
    if not password or not salt_hex or not expected_hash_hex:
        return False
    try:
        _, computed_hex = hash_password(password, salt_hex)
        return hmac.compare_digest(computed_hex, expected_hash_hex)
    except Exception:
        return False


def generate_auth_hash(role: str) -> str:
    prefix = "GC-SUP" if role == "super_admin" else "GC-ADM"
    return f"{prefix}-{secrets.token_hex(16)}"


def auth_hash_digest(raw_hash: str) -> str:
    return hmac.new(_KEY_BYTES, raw_hash.encode("utf-8"), hashlib.sha256).hexdigest()


def encrypt_auth_hash(raw_hash: str) -> str:
    return FERNET.encrypt(raw_hash.encode("utf-8")).decode("utf-8")


def decrypt_auth_hash(user: dict) -> str:
    enc = user.get("auth_hash_enc")
    if enc:
        try:
            return FERNET.decrypt(enc.encode("utf-8")).decode("utf-8")
        except Exception:
            return ""
    return user.get("auth_hash", "")


def sha256_hex(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def is_strong_password(password: str) -> tuple[bool, str]:
    if not isinstance(password, str) or len(password) < 8:
        return False, "Password must be at least 8 characters long."
    if not re.search(r"[A-Z]", password):
        return False, "Password must contain at least one uppercase letter."
    if not re.search(r"[a-z]", password):
        return False, "Password must contain at least one lowercase letter."
    if not re.search(r"[0-9]", password):
        return False, "Password must contain at least one number."
    if not re.search(r"[^A-Za-z0-9]", password):
        return False, "Password must contain at least one special character."
    return True, ""


def normalize_ip(raw_ip: str | None) -> str:
    if not raw_ip:
        return ""
    candidate = str(raw_ip).strip()
    if candidate.startswith("[") and "]" in candidate:
        candidate = candidate[1:candidate.index("]")]
    elif candidate.count(":") == 1 and "." in candidate:
        candidate = candidate.split(":", 1)[0]
    try:
        ip_obj = ipaddress.ip_address(candidate)
        if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.ipv4_mapped:
            ip_obj = ip_obj.ipv4_mapped
        return str(ip_obj)
    except ValueError:
        return ""


def _extract_signed_proxy_client_ip() -> str:
    if not TURNSTILE_SECRET_KEY:
        return ""
    proxied_ip = normalize_ip(request.headers.get("X-Proxy-Client-IP"))
    ts_str = str(request.headers.get("X-Proxy-TS") or "").strip()
    sig_str = str(request.headers.get("X-Proxy-Sig") or "").strip()
    if not proxied_ip or not ts_str or not sig_str:
        return ""
    try:
        ts_val = int(ts_str)
    except ValueError:
        return ""
    if abs(time.time() - ts_val) > 60:
        return ""
    expected = base64.urlsafe_b64encode(
        hmac.new(
            TURNSTILE_SECRET_KEY.encode("utf-8"),
            f"{proxied_ip}|{ts_val}".encode("utf-8"),
            hashlib.sha256,
        ).digest()
    ).decode("ascii").rstrip("=")
    return proxied_ip if hmac.compare_digest(sig_str, expected) else ""


def get_client_ip() -> str:
    signed_ip = _extract_signed_proxy_client_ip()
    if signed_ip:
        return signed_ip
    for header_name in ("CF-Connecting-IP", "True-Client-IP"):
        normalized = normalize_ip(request.headers.get(header_name))
        if normalized:
            return normalized
    forwarded = request.headers.get("X-Forwarded-For")
    if forwarded:
        for part in forwarded.split(","):
            normalized = normalize_ip(part)
            if normalized:
                return normalized
    return normalize_ip(request.remote_addr) or request.remote_addr or "unknown"


def check_rate_limit(ip: str, category: str = "api", max_requests: int = 100, window_sec: int = 60) -> tuple[bool, int]:
    now = time.time()
    key = f"{category}:{ip}"
    with _rate_lock:
        timestamps = [ts for ts in _rate_limit_map.get(key, []) if now - ts < window_sec]
        if len(timestamps) >= max_requests:
            retry_after = max(1, int(-(-(window_sec - (now - timestamps[0])) // 1)))
            _rate_limit_map[key] = timestamps
            return True, retry_after
        timestamps.append(now)
        _rate_limit_map[key] = timestamps
        return False, 0


def get_auth_token() -> str | None:
    auth_header = request.headers.get("Authorization", "")
    if auth_header.startswith("Bearer "):
        return auth_header[7:].strip()
    return None


def create_session(user: dict, client_ip: str, user_agent: str | None) -> tuple[str, int]:
    raw_token = secrets.token_hex(32)
    now = utc_now()
    expires_at = now + timedelta(seconds=SESSION_TTL_SEC)
    sessions_col.insert_one(
        {
            "token_hash": sha256_hex(raw_token),
            "user_id": str(user["_id"]),
            "email": user["email"],
            "role": user["role"],
            "ip": client_ip,
            "user_agent": user_agent or "unknown",
            "created_at": now,
            "expires_at": expires_at,
        }
    )
    return raw_token, int(expires_at.timestamp() * 1000)


def get_current_user() -> dict | None:
    raw_token = get_auth_token()
    if not raw_token:
        return None
    session = sessions_col.find_one({"token_hash": sha256_hex(raw_token)})
    if not session:
        return None
    now = utc_now()
    expires_at = session.get("expires_at")
    if expires_at is not None:
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        if now > expires_at:
            sessions_col.delete_one({"_id": session["_id"]})
            return None
    pending_close = session.get("pending_close_at")
    if pending_close is not None:
        if pending_close.tzinfo is None:
            pending_close = pending_close.replace(tzinfo=timezone.utc)
        if now > pending_close:
            sessions_col.delete_one({"_id": session["_id"]})
            return None
        # Tab reloaded within grace window -> cancel pending close revocation
        sessions_col.update_one({"_id": session["_id"]}, {"$unset": {"pending_close_at": ""}})
    return users_col.find_one({"email": session["email"]})


def delete_session(raw_token: str | None) -> None:
    if raw_token:
        sessions_col.delete_one({"token_hash": sha256_hex(raw_token)})


def format_user_public(user: dict) -> dict:
    return {
        "email": user["email"],
        "role": user["role"],
        "authHash": decrypt_auth_hash(user),
        "createdBy": user.get("created_by", ""),
        "createdAt": user["created_at"].isoformat() if isinstance(user.get("created_at"), datetime) else None,
        "lastLoginAt": user["last_login_at"].isoformat() if isinstance(user.get("last_login_at"), datetime) else None,
    }


def send_reset_email(to_email: str, code: str) -> bool:
    if not (SMTP_HOST and SMTP_USER and SMTP_PASS):
        print(f"[Password Reset Fallback] Email: {to_email} | 6-Digit Code: {code}")
        return False

    msg = EmailMessage()
    msg["Subject"] = "Greenovation CMS // Password Reset Verification Code"
    msg["From"] = SMTP_FROM
    msg["To"] = to_email
    msg.set_content(
        f"Greenovation Club CMS Security Relay\n\n"
        f"Your password reset verification code is: {code}\n"
        f"This code expires in 15 minutes.\n\n"
        f"If you did not request this reset, please ignore this email."
    )
    with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=15) as server:
        server.starttls()
        server.login(SMTP_USER, SMTP_PASS)
        server.send_message(msg)
    return True


def resolve_cors_origin(req_origin: str | None) -> str | None:
    if not req_origin:
        return None
    if req_origin in DEFAULT_ALLOWED_ORIGINS:
        return req_origin
    if not IS_PROD and LOCALHOST_ORIGIN_RE.match(req_origin):
        return req_origin
    return None


def json_response(status_code: int, payload: object) -> Response:
    resp = make_response(json.dumps(payload, indent=2, ensure_ascii=False), status_code)
    resp.mimetype = "application/json; charset=utf-8"
    return resp


def error_response(status_code: int, message: str, internal_error: Exception | None = None) -> Response:
    if internal_error is not None:
        print(f"[Security Alert / Server Error] [{utc_now().isoformat()}] {internal_error}")
    safe_msg = "An internal server error occurred." if (IS_PROD and status_code == 500) else message
    return json_response(status_code, {"error": safe_msg, "status": status_code})


def validate_magic_bytes(buf: bytes, ext: str) -> bool:
    if len(buf) < 4:
        return False
    if ext in (".jpg", ".jpeg"):
        return buf[:3] == b"\xff\xd8\xff"
    if ext == ".png":
        return buf[:4] == b"\x89PNG"
    if ext == ".gif":
        return buf[:4] == b"GIF8"
    if ext == ".webp":
        return len(buf) >= 12 and buf[:4] == b"RIFF" and buf[8:12] == b"WEBP"
    if ext == ".pdf":
        return buf[:4] == b"%PDF"
    if ext == ".svg":
        text = buf[:4096].decode("utf-8", errors="ignore")
        if "<svg" not in text and "<?xml" not in text:
            return False
        if re.search(r"<script|onload=|onerror=|javascript:", text, re.IGNORECASE):
            return False
        return True
    return False

