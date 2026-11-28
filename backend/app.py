import base64
import hashlib
import hmac
import json
import mimetypes
import os
import re
import secrets
import smtplib
import threading
import time
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from pathlib import Path

from dotenv import load_dotenv
from flask import Flask, Response, make_response, redirect, request, send_from_directory
from pymongo import ASCENDING, MongoClient

# ====================================================================
# 1. ENVIRONMENT CONFIGURATION & MONGODB CONNECTION
# ====================================================================
BACKEND_DIR = Path(__file__).resolve().parent
ROOT_DIR = BACKEND_DIR.parent
load_dotenv(BACKEND_DIR / ".env")

ENV_NAME = os.environ.get("FLASK_ENV") or os.environ.get("NODE_ENV") or "development"
IS_PROD = ENV_NAME == "production"
PORT = int(os.environ.get("PORT", "8080"))
HOST = os.environ.get("HOST", "0.0.0.0")
START_TIME = time.monotonic()

MONGODB_URI = os.environ.get("MONGODB_URI", "mongodb://localhost:27017")
MONGODB_DB_NAME = os.environ.get("MONGODB_DB_NAME", "greenovation_cms")

SMTP_HOST = os.environ.get("SMTP_HOST", "").strip()
SMTP_PORT = int(os.environ.get("SMTP_PORT", "587") or 587)
SMTP_USER = os.environ.get("SMTP_USER", "").strip()
SMTP_PASS = os.environ.get("SMTP_PASS", "").strip()
SMTP_FROM = os.environ.get("SMTP_FROM", SMTP_USER or "greeninnovationclubmsit@gmail.com").strip()

DEFAULT_SUPERADMIN_EMAIL = os.environ.get("DEFAULT_SUPERADMIN_EMAIL", "superadmin@greenovation.msit").strip().lower()
DEFAULT_SUPERADMIN_PASSWORD = os.environ.get("DEFAULT_SUPERADMIN_PASSWORD", "Greenovation@2026!")
DEFAULT_ADMIN_EMAIL = os.environ.get("DEFAULT_ADMIN_EMAIL", "admin@greenovation.msit").strip().lower()
DEFAULT_ADMIN_PASSWORD = os.environ.get("DEFAULT_ADMIN_PASSWORD", "Greenovation@2026!")

ADMIN_DIR = BACKEND_DIR / "admin"
FRONTEND_DIR = ROOT_DIR / "frontend"
FRONTEND_DATA_DIR = FRONTEND_DIR / "public" / "data"
FRONTEND_UPLOADS_DIR = FRONTEND_DIR / "public" / "images" / "uploads"

FRONTEND_DATA_DIR.mkdir(parents=True, exist_ok=True)
FRONTEND_UPLOADS_DIR.mkdir(parents=True, exist_ok=True)

VALID_ROLES = {"admin", "super_admin"}
VALID_COLLECTIONS = {
    "events": "events.json",
    "members": "members.json",
    "achievements": "achievements.json",
    "magazines": "magazines.json",
    "gallery": "gallery.json",
    "site_config": "site_config.json",
}
ALLOWED_UPLOAD_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".pdf", ".svg"}

DEFAULT_ALLOWED_ORIGINS = {
    "http://localhost:3000",
    "http://localhost:8080",
    "http://127.0.0.1:3000",
    "http://127.0.0.1:8080",
}
if os.environ.get("ALLOWED_ORIGINS"):
    for origin in os.environ["ALLOWED_ORIGINS"].split(","):
        trimmed = origin.strip()
        if trimmed:
            DEFAULT_ALLOWED_ORIGINS.add(trimmed)

LOCALHOST_ORIGIN_RE = re.compile(r"^http://(localhost|127\.0\.0\.1)(:\d+)?$")
EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$")

mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("image/avif", ".avif")
mimetypes.add_type("application/javascript", ".js")

app = Flask(__name__)
app.secret_key = os.environ.get("FLASK_SECRET_KEY") or secrets.token_hex(32)
app.config["MAX_CONTENT_LENGTH"] = 25 * 1024 * 1024  # 25 MB limit

SESSION_TTL_SEC = 2 * 60 * 60  # 2 Hours
RESET_TTL_SEC = 15 * 60        # 15 Minutes
MAX_FAILED_LOGINS = 5
ACCOUNT_LOCK_SEC = 15 * 60     # 15 Minutes


# ====================================================================
# 2. MONGODB CLIENT, INDEXES & SEED BOOTSTRAP
# ====================================================================
mongo_client = MongoClient(MONGODB_URI, serverSelectionTimeoutMS=5000)
db = mongo_client[MONGODB_DB_NAME]
users_col = db["users"]
sessions_col = db["sessions"]
resets_col = db["password_resets"]
settings_col = db["settings"]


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


def read_data_file(file_name: str):
    file_path = FRONTEND_DATA_DIR / file_name
    if not file_path.exists():
        return None
    try:
        return json.loads(file_path.read_text(encoding="utf-8"))
    except Exception as err:
        print(f"[Data Integrity Error] Reading {file_name}: {err}")
        return None


def write_data_file(file_name: str, data: object) -> None:
    file_path = FRONTEND_DATA_DIR / file_name
    file_path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")


def init_database() -> None:
    users_col.create_index([("email", ASCENDING)], unique=True)
    users_col.create_index([("auth_hash", ASCENDING)], unique=True)
    sessions_col.create_index([("token_hash", ASCENDING)], unique=True)
    sessions_col.create_index([("expires_at", ASCENDING)], expireAfterSeconds=0)
    resets_col.create_index([("expires_at", ASCENDING)], expireAfterSeconds=0)
    resets_col.create_index([("email", ASCENDING)])

    if users_col.count_documents({"role": "super_admin"}) == 0:
        salt_hex, pw_hash = hash_password(DEFAULT_SUPERADMIN_PASSWORD)
        super_hash = generate_auth_hash("super_admin")
        users_col.insert_one(
            {
                "email": DEFAULT_SUPERADMIN_EMAIL,
                "role": "super_admin",
                "password_salt": salt_hex,
                "password_hash": pw_hash,
                "auth_hash": super_hash,
                "created_by": "system_seed",
                "failed_attempts": 0,
                "locked_until": None,
                "created_at": utc_now(),
                "last_login_at": None,
            }
        )
        print(f"[Seed] Created initial Super Admin: {DEFAULT_SUPERADMIN_EMAIL} | Hash: {super_hash}")

    if users_col.count_documents({"role": "admin"}) == 0:
        salt_hex, pw_hash = hash_password(DEFAULT_ADMIN_PASSWORD)
        admin_hash = generate_auth_hash("admin")
        users_col.insert_one(
            {
                "email": DEFAULT_ADMIN_EMAIL,
                "role": "admin",
                "password_salt": salt_hex,
                "password_hash": pw_hash,
                "auth_hash": admin_hash,
                "created_by": "system_seed",
                "failed_attempts": 0,
                "locked_until": None,
                "created_at": utc_now(),
                "last_login_at": None,
            }
        )
        print(f"[Seed] Created initial Admin: {DEFAULT_ADMIN_EMAIL} | Hash: {admin_hash}")

    site_cfg = read_data_file("site_config.json") or {}
    default_cloudinary = site_cfg.get("cloudinaryEnabled", True)
    if settings_col.count_documents({"_id": "global"}) == 0:
        settings_col.insert_one(
            {
                "_id": "global",
                "cloudinaryEnabled": bool(default_cloudinary),
                "updatedAt": utc_now(),
                "updatedBy": "system_seed",
            }
        )
    if "cloudinaryEnabled" not in site_cfg:
        doc = settings_col.find_one({"_id": "global"}) or {}
        site_cfg["cloudinaryEnabled"] = bool(doc.get("cloudinaryEnabled", True))
        write_data_file("site_config.json", site_cfg)


init_database()


# ====================================================================
# 3. RATE LIMITING & SESSION AUTH HELPERS
# ====================================================================
_rate_lock = threading.Lock()
_rate_limit_map: dict[str, list[float]] = {}


def get_client_ip() -> str:
    forwarded = request.headers.get("X-Forwarded-For")
    if forwarded:
        return forwarded.split(",")[0].strip()
    return request.remote_addr or "unknown"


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
    return request.cookies.get("greenovation_session")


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
    expires_at = session.get("expires_at")
    if expires_at is not None:
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        if utc_now() > expires_at:
            sessions_col.delete_one({"_id": session["_id"]})
            return None
    user = users_col.find_one({"email": session["email"]})
    return user


def delete_session(raw_token: str | None) -> None:
    if raw_token:
        sessions_col.delete_one({"token_hash": sha256_hex(raw_token)})


def format_user_public(user: dict) -> dict:
    return {
        "email": user["email"],
        "role": user["role"],
        "authHash": user["auth_hash"],
        "createdBy": user.get("created_by", ""),
        "createdAt": user["created_at"].isoformat() if isinstance(user.get("created_at"), datetime) else None,
        "lastLoginAt": user["last_login_at"].isoformat() if isinstance(user.get("last_login_at"), datetime) else None,
    }


def send_reset_email(to_email: str, code: str) -> bool:
    if not (SMTP_HOST and SMTP_USER and SMTP_PASS):
        if not IS_PROD:
            print(f"[DEV PASSWORD RESET] Verification code for {to_email}: {code} (expires in 15 min)")
        return False

    msg = EmailMessage()
    msg["Subject"] = "Greenovation CMS — Password Reset Code"
    msg["From"] = SMTP_FROM
    msg["To"] = to_email
    msg.set_content(
        f"Greenovation Tactical Command Center\n\n"
        f"Your password reset verification code is: {code}\n"
        f"This code expires in 15 minutes.\n\n"
        f"If you did not request this reset, ignore this email."
    )

    if SMTP_PORT == 465:
        with smtplib.SMTP_SSL(SMTP_HOST, SMTP_PORT, timeout=10) as server:
            server.login(SMTP_USER, SMTP_PASS)
            server.send_message(msg)
    else:
        with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=10) as server:
            server.starttls()
            server.login(SMTP_USER, SMTP_PASS)
            server.send_message(msg)
    return True


# ====================================================================
# 4. SECURITY HEADERS, CORS, JSON & MAGIC BYTES HELPERS
# ====================================================================
def resolve_cors_origin(req_origin: str | None) -> str | None:
    if not req_origin:
        return None
    if req_origin in DEFAULT_ALLOWED_ORIGINS:
        return req_origin
    if not IS_PROD and LOCALHOST_ORIGIN_RE.match(req_origin):
        return req_origin
    return None


@app.before_request
def handle_preflight_and_rate_limit():
    if request.method == "OPTIONS":
        return make_response("", 204)

    if request.path.startswith("/api/"):
        limited, retry_after = check_rate_limit(get_client_ip(), "api", 150, 60)
        if limited:
            resp = error_response(429, f"Rate limit exceeded. Try again in {retry_after}s.")
            resp.headers["Retry-After"] = str(retry_after)
            return resp
    return None


@app.after_request
def apply_security_headers(response: Response) -> Response:
    allowed_origin = resolve_cors_origin(request.headers.get("Origin"))
    if allowed_origin:
        response.headers["Access-Control-Allow-Origin"] = allowed_origin
        response.headers["Access-Control-Allow-Credentials"] = "true"
        response.headers["Vary"] = "Origin"

    response.headers["Access-Control-Allow-Methods"] = "GET, POST, PUT, DELETE, OPTIONS"
    response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization"
    response.headers["Content-Security-Policy"] = (
        "default-src 'self'; "
        "script-src 'self' 'unsafe-inline'; "
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
        "img-src 'self' data: https: blob:; "
        "font-src 'self' data: https://fonts.gstatic.com; "
        "connect-src 'self' http://localhost:* http://127.0.0.1:*; "
        "frame-ancestors 'none'; "
        "object-src 'none'; "
        "base-uri 'self';"
    )
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["X-Frame-Options"] = "DENY"
    response.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"

    if request.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    return response


def json_response(status_code: int, payload: object) -> Response:
    resp = make_response(json.dumps(payload, indent=2, ensure_ascii=False), status_code)
    resp.mimetype = "application/json; charset=utf-8"
    return resp


def error_response(status_code: int, message: str, internal_error: Exception | None = None) -> Response:
    if internal_error is not None:
        print(f"[Security Alert / Server Error] [{utc_now().isoformat()}] {internal_error}")
    safe_msg = "An internal server error occurred." if (IS_PROD and status_code == 500) else message
    return json_response(status_code, {"error": safe_msg, "status": status_code})


@app.errorhandler(413)
def handle_payload_too_large(_err):
    return error_response(413, "Payload exceeds maximum allowed size (25MB)")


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


# ====================================================================
# 5. AUTHENTICATION, REGISTRATION & PASSWORD RESET ROUTES
# ====================================================================
@app.route("/api/auth/login", methods=["POST"])
def auth_login():
    limited, retry_after = check_rate_limit(get_client_ip(), "auth_login", 10, 15 * 60)
    if limited:
        resp = error_response(429, f"Too many login attempts. Locked for {retry_after}s.")
        resp.headers["Retry-After"] = str(retry_after)
        return resp

    try:
        body = request.get_json(force=True, silent=False) or {}
    except Exception as err:
        return error_response(400, "Malformed authentication request", err)

    email = str(body.get("email") or body.get("username") or "").strip().lower()
    password = str(body.get("password") or "")
    role = str(body.get("role") or "").strip().lower()

    if not EMAIL_RE.match(email) or not password or role not in VALID_ROLES:
        return error_response(400, "Valid email, password, and clearance role are required.")

    user = users_col.find_one({"email": email})
    now = utc_now()

    if user:
        locked_until = user.get("locked_until")
        if locked_until is not None:
            if locked_until.tzinfo is None:
                locked_until = locked_until.replace(tzinfo=timezone.utc)
            if now < locked_until:
                wait_s = max(1, int((locked_until - now).total_seconds()))
                return error_response(429, f"Account temporarily locked due to failed logins. Retry in {wait_s}s.")

    valid_pw = bool(user) and verify_password(password, user.get("password_salt", ""), user.get("password_hash", ""))
    valid_role = bool(user) and (user.get("role") == role)

    if not (valid_pw and valid_role):
        if user:
            fails = int(user.get("failed_attempts", 0)) + 1
            update_fields: dict = {"failed_attempts": fails}
            if fails >= MAX_FAILED_LOGINS:
                update_fields["locked_until"] = now + timedelta(seconds=ACCOUNT_LOCK_SEC)
            users_col.update_one({"_id": user["_id"]}, {"$set": update_fields})
        return error_response(401, "Invalid email, password, or clearance role.")

    users_col.update_one(
        {"_id": user["_id"]},
        {"$set": {"failed_attempts": 0, "locked_until": None, "last_login_at": now}},
    )

    token, expires_ms = create_session(user, get_client_ip(), request.headers.get("User-Agent"))
    resp = json_response(
        200,
        {
            "success": True,
            "message": "Security clearance verified",
            "token": token,
            "expiresAt": expires_ms,
            "user": format_user_public(user),
        },
    )
    is_https = request.headers.get("X-Forwarded-Proto") == "https" or request.is_secure
    resp.set_cookie(
        "greenovation_session",
        token,
        max_age=SESSION_TTL_SEC,
        path="/",
        httponly=True,
        samesite="Strict",
        secure=(is_https or IS_PROD),
    )
    return resp


@app.route("/api/auth/register", methods=["POST"])
def auth_register():
    limited, retry_after = check_rate_limit(get_client_ip(), "auth_register", 10, 15 * 60)
    if limited:
        resp = error_response(429, f"Too many registration attempts. Retry in {retry_after}s.")
        resp.headers["Retry-After"] = str(retry_after)
        return resp

    try:
        body = request.get_json(force=True, silent=False) or {}
    except Exception as err:
        return error_response(400, "Malformed registration payload", err)

    email = str(body.get("email") or body.get("username") or "").strip().lower()
    password = str(body.get("password") or "")
    target_role = str(body.get("role") or "").strip().lower()
    sponsor_hash = str(body.get("sponsorHash") or body.get("authHash") or "").strip()

    if not EMAIL_RE.match(email):
        return error_response(400, "Please provide a valid email address as username.")
    if target_role not in VALID_ROLES:
        return error_response(400, "Role must be either 'admin' or 'super_admin'.")

    ok_pw, pw_msg = is_strong_password(password)
    if not ok_pw:
        return error_response(400, pw_msg)
    if not sponsor_hash:
        return error_response(403, "Sponsoring Admin or Super Admin authorization hash is required.")

    sponsor = users_col.find_one({"auth_hash": sponsor_hash})
    if not sponsor:
        return error_response(403, "Invalid authorization hash.")

    if target_role == "super_admin" and sponsor.get("role") != "super_admin":
        return error_response(403, "Permission denied: only a Super Admin hash can create a Super Admin account.")

    if users_col.find_one({"email": email}):
        return error_response(409, "An account with this email already exists.")

    salt_hex, pw_hash = hash_password(password)
    new_auth_hash = generate_auth_hash(target_role)
    doc = {
        "email": email,
        "role": target_role,
        "password_salt": salt_hex,
        "password_hash": pw_hash,
        "auth_hash": new_auth_hash,
        "created_by": sponsor["email"],
        "failed_attempts": 0,
        "locked_until": None,
        "created_at": utc_now(),
        "last_login_at": None,
    }
    users_col.insert_one(doc)

    return json_response(
        201,
        {
            "success": True,
            "message": f"{target_role.replace('_', ' ').title()} account registered.",
            "user": format_user_public(doc),
        },
    )


@app.route("/api/auth/forgot-password", methods=["POST"])
def auth_forgot_password():
    limited, retry_after = check_rate_limit(get_client_ip(), "auth_forgot", 5, 15 * 60)
    if limited:
        resp = error_response(429, f"Too many reset requests. Retry in {retry_after}s.")
        resp.headers["Retry-After"] = str(retry_after)
        return resp

    try:
        body = request.get_json(force=True, silent=False) or {}
    except Exception as err:
        return error_response(400, "Malformed request", err)

    email = str(body.get("email") or body.get("username") or "").strip().lower()
    if not EMAIL_RE.match(email):
        return error_response(400, "Please enter a valid registered email address.")

    user = users_col.find_one({"email": email})
    sent_via_smtp = False
    if user:
        code = f"{secrets.randbelow(900000) + 100000}"
        resets_col.delete_many({"email": email})
        resets_col.insert_one(
            {
                "email": email,
                "code_hash": sha256_hex(code),
                "used": False,
                "created_at": utc_now(),
                "expires_at": utc_now() + timedelta(seconds=RESET_TTL_SEC),
            }
        )
        try:
            sent_via_smtp = send_reset_email(email, code)
        except Exception as err:
            return error_response(500, "Failed to dispatch reset email", err)

    payload: dict = {
        "success": True,
        "message": "If an account exists for this email, a 6-digit reset code has been sent (valid 15 minutes).",
        "smtpConfigured": bool(SMTP_HOST and SMTP_USER and SMTP_PASS),
        "emailDispatched": sent_via_smtp,
    }
    return json_response(200, payload)


@app.route("/api/auth/reset-password", methods=["POST"])
def auth_reset_password():
    limited, retry_after = check_rate_limit(get_client_ip(), "auth_reset", 10, 15 * 60)
    if limited:
        resp = error_response(429, f"Too many reset attempts. Retry in {retry_after}s.")
        resp.headers["Retry-After"] = str(retry_after)
        return resp

    try:
        body = request.get_json(force=True, silent=False) or {}
    except Exception as err:
        return error_response(400, "Malformed reset payload", err)

    email = str(body.get("email") or body.get("username") or "").strip().lower()
    code = str(body.get("code") or body.get("token") or "").strip()
    new_password = str(body.get("newPassword") or body.get("password") or "")

    if not EMAIL_RE.match(email) or not code:
        return error_response(400, "Email and 6-digit verification code are required.")

    ok_pw, pw_msg = is_strong_password(new_password)
    if not ok_pw:
        return error_response(400, pw_msg)

    reset_doc = resets_col.find_one({"email": email, "code_hash": sha256_hex(code), "used": False})
    if not reset_doc:
        return error_response(400, "Invalid or expired reset code.")

    expires_at = reset_doc.get("expires_at")
    if expires_at is not None:
        if expires_at.tzinfo is None:
            expires_at = expires_at.replace(tzinfo=timezone.utc)
        if utc_now() > expires_at:
            return error_response(400, "Reset code has expired. Please request a new one.")

    salt_hex, pw_hash = hash_password(new_password)
    users_col.update_one(
        {"email": email},
        {"$set": {"password_salt": salt_hex, "password_hash": pw_hash, "failed_attempts": 0, "locked_until": None}},
    )
    resets_col.update_one({"_id": reset_doc["_id"]}, {"$set": {"used": True}})
    sessions_col.delete_many({"email": email})

    return json_response(200, {"success": True, "message": "Password updated successfully. Please sign in."})


@app.route("/api/auth/verify", methods=["GET"])
def auth_verify():
    user = get_current_user()
    if not user:
        return json_response(200, {"authenticated": False, "user": None})
    return json_response(200, {"authenticated": True, "user": format_user_public(user)})


@app.route("/api/auth/me", methods=["GET"])
def auth_me():
    user = get_current_user()
    if not user:
        return error_response(401, "Authentication required")
    return json_response(200, {"user": format_user_public(user)})


@app.route("/api/auth/rotate-hash", methods=["POST"])
def auth_rotate_hash():
    user = get_current_user()
    if not user:
        return error_response(401, "Authentication required")
    new_hash = generate_auth_hash(user["role"])
    users_col.update_one({"_id": user["_id"]}, {"$set": {"auth_hash": new_hash}})
    return json_response(200, {"success": True, "authHash": new_hash})


@app.route("/api/auth/logout", methods=["POST"])
def auth_logout():
    delete_session(get_auth_token())
    resp = json_response(200, {"message": "Session terminated"})
    resp.set_cookie("greenovation_session", "", max_age=0, path="/", httponly=True, samesite="Strict")
    return resp


# ====================================================================
# 6. SUPER ADMIN CONTROLS & CLOUDINARY RENDER TOGGLE
# ====================================================================
def get_cloudinary_enabled() -> bool:
    doc = settings_col.find_one({"_id": "global"})
    if doc and "cloudinaryEnabled" in doc:
        return bool(doc["cloudinaryEnabled"])
    site_cfg = read_data_file("site_config.json") or {}
    return bool(site_cfg.get("cloudinaryEnabled", True))


@app.route("/api/cloudinary-status", methods=["GET"])
def cloudinary_status():
    return json_response(200, {"cloudinaryEnabled": get_cloudinary_enabled()})


@app.route("/api/superadmin/cloudinary", methods=["GET", "PUT"])
def superadmin_cloudinary():
    if request.method == "GET":
        return json_response(200, {"cloudinaryEnabled": get_cloudinary_enabled()})

    user = get_current_user()
    if not user:
        return error_response(401, "Authentication required")
    if user.get("role") != "super_admin":
        return error_response(403, "Forbidden: only Super Admin can toggle Cloudinary rendering.")

    try:
        body = request.get_json(force=True, silent=False) or {}
        if "enabled" not in body:
            return error_response(400, '"enabled" boolean is required')
        enabled = bool(body["enabled"])
        settings_col.update_one(
            {"_id": "global"},
            {"$set": {"cloudinaryEnabled": enabled, "updatedAt": utc_now(), "updatedBy": user["email"]}},
            upsert=True,
        )
        site_cfg = read_data_file("site_config.json") or {}
        site_cfg["cloudinaryEnabled"] = enabled
        write_data_file("site_config.json", site_cfg)
        return json_response(
            200,
            {
                "success": True,
                "cloudinaryEnabled": enabled,
                "message": f"Cloudinary rendering turned {'ON' if enabled else 'OFF (local fallback)'}",
            },
        )
    except Exception as err:
        return error_response(400, "Failed to update Cloudinary toggle", err)


@app.route("/api/superadmin/users", methods=["GET"])
def superadmin_list_users():
    user = get_current_user()
    if not user:
        return error_response(401, "Authentication required")
    if user.get("role") != "super_admin":
        return error_response(403, "Forbidden: Super Admin clearance required")

    rows = []
    for u in users_col.find().sort("created_at", ASCENDING):
        rows.append(
            {
                "email": u["email"],
                "role": u["role"],
                "createdBy": u.get("created_by", ""),
                "createdAt": u["created_at"].isoformat() if isinstance(u.get("created_at"), datetime) else None,
                "lastLoginAt": u["last_login_at"].isoformat() if isinstance(u.get("last_login_at"), datetime) else None,
            }
        )
    return json_response(200, {"users": rows, "total": len(rows)})


# ====================================================================
# 7. PUBLIC SYSTEM & HEALTH ENDPOINTS
# ====================================================================
@app.route("/api/health", methods=["GET"])
def api_health():
    db_ok = True
    try:
        mongo_client.admin.command("ping")
    except Exception:
        db_ok = False

    return json_response(
        200,
        {
            "status": "ok" if db_ok else "degraded",
            "service": "Greenovation Custom Headless CMS (Flask + MongoDB)",
            "version": "3.0.0",
            "database": "connected" if db_ok else "unreachable",
            "cloudinaryEnabled": get_cloudinary_enabled(),
            "uptimeSeconds": int(time.monotonic() - START_TIME),
            "timestamp": utc_now().isoformat(),
            "collections": list(VALID_COLLECTIONS.keys()),
        },
    )


@app.route("/api/stats", methods=["GET"])
def api_stats():
    def get_count(obj, key: str) -> int:
        if isinstance(obj, list):
            return len(obj)
        if isinstance(obj, dict) and isinstance(obj.get(key), list):
            return len(obj[key])
        return 0

    media_count = 0
    try:
        media_count = sum(
            1 for f in FRONTEND_UPLOADS_DIR.iterdir() if f.is_file() and f.name not in {".gitkeep", ".DS_Store"}
        )
    except Exception:
        pass

    return json_response(
        200,
        {
            "counts": {
                "events": get_count(read_data_file("events.json"), "events"),
                "members": get_count(read_data_file("members.json"), "members"),
                "achievements": get_count(read_data_file("achievements.json"), "achievements"),
                "magazines": get_count(read_data_file("magazines.json"), "magazines"),
                "gallery": get_count(read_data_file("gallery.json"), "gallery"),
                "media": media_count,
            },
            "cloudinaryEnabled": get_cloudinary_enabled(),
            "timestamp": utc_now().isoformat(),
        },
    )


# ====================================================================
# 8. MEDIA ASSET MANAGEMENT
# ====================================================================
@app.route("/api/media", methods=["GET"])
def list_media():
    try:
        media_list = []
        for entry in FRONTEND_UPLOADS_DIR.iterdir():
            if not entry.is_file() or entry.name in {".gitkeep", ".DS_Store"}:
                continue
            stat = entry.stat()
            media_list.append(
                {
                    "name": entry.name,
                    "url": f"/images/uploads/{entry.name}",
                    "size": stat.st_size,
                    "mtime": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
                    "isImage": bool(re.search(r"\.(jpg|jpeg|png|gif|webp|svg)$", entry.name, re.IGNORECASE)),
                    "isPdf": bool(re.search(r"\.pdf$", entry.name, re.IGNORECASE)),
                }
            )
        media_list.sort(key=lambda item: item["mtime"], reverse=True)
        return json_response(200, {"media": media_list, "total": len(media_list)})
    except Exception as err:
        return error_response(500, "Unable to inspect media repository", err)


@app.route("/api/media/<path:raw_name>", methods=["DELETE"])
def delete_media(raw_name: str):
    if not get_current_user():
        return error_response(401, "Administrative authorization required to delete assets")

    try:
        file_name = Path(raw_name).name
        target_path = (FRONTEND_UPLOADS_DIR / file_name).resolve()
        if FRONTEND_UPLOADS_DIR.resolve() not in target_path.parents or not target_path.is_file():
            return error_response(404, "Media asset not found")

        target_path.unlink()
        return json_response(200, {"message": f'Asset "{file_name}" removed successfully', "name": file_name})
    except Exception as err:
        return error_response(500, "Error deleting asset", err)


@app.route("/api/upload", methods=["POST"])
def upload_media():
    if not get_current_user():
        return error_response(401, "Administrative authorization required for file uploads")

    limited, retry_after = check_rate_limit(get_client_ip(), "upload", 30, 60)
    if limited:
        resp = error_response(429, f"Upload limit exceeded. Try again in {retry_after}s.")
        resp.headers["Retry-After"] = str(retry_after)
        return resp

    try:
        body = request.get_json(force=True, silent=False) or {}
        filename = body.get("filename")
        data = body.get("data")
        if not filename or not data:
            return error_response(400, 'Both "filename" and "data" (Base64) are required')

        ext = Path(filename).suffix.lower()
        if ext not in ALLOWED_UPLOAD_EXTS:
            return error_response(400, f'File type "{ext}" is not permitted for security reasons')

        base64_str = re.sub(r"^data:[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+;base64,", "", str(data))
        file_bytes = base64.b64decode(base64_str)

        if not validate_magic_bytes(file_bytes, ext):
            return error_response(400, f'File signature mismatch for "{ext}". Possible counterfeit file.')

        stem = Path(filename).stem
        clean_base = re.sub(r"[^a-zA-Z0-9_-]", "_", stem)[:48]
        unique_suffix = f"{int(time.time() * 1000)}_{secrets.token_hex(4)}"
        final_name = f"{clean_base}_{unique_suffix}{ext}"
        target_path = (FRONTEND_UPLOADS_DIR / final_name).resolve()

        if FRONTEND_UPLOADS_DIR.resolve() not in target_path.parents:
            return error_response(403, "Path traversal detected")

        target_path.write_bytes(file_bytes)

        return json_response(
            201,
            {
                "success": True,
                "message": "Asset uploaded and verified",
                "name": final_name,
                "url": f"/images/uploads/{final_name}",
                "size": len(file_bytes),
            },
        )
    except Exception as err:
        return error_response(500, "File processing failed", err)


# ====================================================================
# 9. SITE SETTINGS ROUTE
# ====================================================================
@app.route("/api/site_config", methods=["GET", "PUT", "POST"])
@app.route("/api/site-config", methods=["GET", "PUT", "POST"])
@app.route("/api/config", methods=["GET", "PUT", "POST"])
def site_config_route():
    if request.method == "GET":
        config = read_data_file("site_config.json")
        if config is None:
            return error_response(404, "Configuration not found")
        config["cloudinaryEnabled"] = get_cloudinary_enabled()
        return json_response(200, config)

    user = get_current_user()
    if not user:
        return error_response(401, "Administrative authorization required to update settings")

    try:
        body = request.get_json(force=True, silent=False) or {}
        current_config = read_data_file("site_config.json") or {}
        rec = body.get("recruitment") or {}
        contact = body.get("contact") or {}

        cloudinary_flag = get_cloudinary_enabled()
        if "cloudinaryEnabled" in body and user.get("role") == "super_admin":
            cloudinary_flag = bool(body["cloudinaryEnabled"])
            settings_col.update_one(
                {"_id": "global"},
                {"$set": {"cloudinaryEnabled": cloudinary_flag, "updatedAt": utc_now(), "updatedBy": user["email"]}},
                upsert=True,
            )

        updated_config = {
            **current_config,
            "cloudinaryEnabled": cloudinary_flag,
            "recruitment": {
                "isOpen": bool(rec.get("isOpen")),
                "badge": str(rec.get("badge") or "")[:100],
                "heading": str(rec.get("heading") or "")[:100],
                "notice": str(rec.get("notice") or "")[:500],
                "applyLink": str(rec.get("applyLink") or "")[:300],
            },
            "contact": {
                "email": str(contact.get("email") or "")[:100],
                "phone": str(contact.get("phone") or "")[:50],
                "location": str(contact.get("location") or "")[:300],
                "linkedin": str(contact.get("linkedin") or "")[:200],
                "instagram": str(contact.get("instagram") or "")[:200],
                "youtube": str(contact.get("youtube") or "")[:200],
            },
        }
        write_data_file("site_config.json", updated_config)
        return json_response(200, {"message": "Site configuration deployed", "config": updated_config})
    except Exception as err:
        return error_response(400, "Invalid settings payload", err)


# ====================================================================
# 10. GENERIC REST CRUD FOR CONTENT COLLECTIONS
# ====================================================================
@app.route("/api/<collection_name>", methods=["GET", "POST"])
@app.route("/api/<collection_name>/<path:item_id>", methods=["GET", "PUT", "DELETE"])
def collection_crud(collection_name: str, item_id: str | None = None):
    if collection_name not in VALID_COLLECTIONS:
        return error_response(404, "Endpoint does not exist")

    file_name = VALID_COLLECTIONS[collection_name]
    current_data = read_data_file(file_name)
    if current_data is None:
        return error_response(404, f'Collection "{collection_name}" not found')

    is_bare_array = isinstance(current_data, list)
    list_key = None if is_bare_array else (next(iter(current_data.keys()), None) or collection_name)
    items = list(current_data) if is_bare_array else list(current_data.get(list_key) or [])

    if request.method == "GET":
        if item_id is None:
            return json_response(200, current_data)
        found = next(
            (
                i
                for i in items
                if (isinstance(i, dict) and (i.get("id") == item_id or i.get("image") == item_id)) or i == item_id
            ),
            None,
        )
        if found is None:
            return error_response(404, f'Item "{item_id}" not found in {collection_name}')
        return json_response(200, found)

    if not get_current_user():
        return error_response(401, f"Administrative authorization required to modify {collection_name}")

    if request.method == "POST":
        try:
            body = request.get_json(force=True, silent=False) or {}
            if collection_name == "gallery":
                image_src = body if isinstance(body, str) else (body.get("image") or body.get("url"))
                if not image_src:
                    return error_response(400, "Image URL required for gallery")
                if all(isinstance(i, str) for i in items) and items:
                    items.append(str(image_src)[:500])
                else:
                    items.append({"image": str(image_src)[:500]})
            else:
                raw_id = body.get("id")
                clean_id = re.sub(r"[^a-zA-Z0-9_-]", "", str(raw_id)) if raw_id else f"{collection_name[0]}_{int(time.time() * 1000)}"
                new_item = {**body, "id": clean_id}
                items.append(new_item)

            updated_payload = items if is_bare_array else {**current_data, list_key: items}
            write_data_file(file_name, updated_payload)
            return json_response(201, {"message": "Item created successfully", "item": items[-1]})
        except Exception as err:
            return error_response(400, "Create operation failed", err)

    if request.method == "PUT" and item_id is not None:
        try:
            body = request.get_json(force=True, silent=False) or {}
            idx = next(
                (
                    idx
                    for idx, i in enumerate(items)
                    if (isinstance(i, dict) and (i.get("id") == item_id or i.get("image") == item_id)) or i == item_id
                ),
                -1,
            )
            if idx == -1:
                return error_response(404, f'Item "{item_id}" not found for update')

            if collection_name == "gallery":
                existing = items[idx]
                fallback_img = existing if isinstance(existing, str) else existing.get("image", "")
                new_img = str(body.get("image") or body.get("url") or fallback_img)[:500]
                items[idx] = new_img if isinstance(existing, str) else {"image": new_img}
            else:
                items[idx] = {**items[idx], **body, "id": item_id}

            updated_payload = items if is_bare_array else {**current_data, list_key: items}
            write_data_file(file_name, updated_payload)
            return json_response(200, {"message": "Item updated successfully", "item": items[idx]})
        except Exception as err:
            return error_response(400, "Update operation failed", err)

    if request.method == "DELETE" and item_id is not None:
        initial_len = len(items)
        if collection_name == "gallery":
            def keep_gallery_item(entry):
                src = entry.get("image", "") if isinstance(entry, dict) else str(entry)
                return src != item_id and item_id not in src
            items = [i for i in items if keep_gallery_item(i)]
        else:
            items = [i for i in items if not (isinstance(i, dict) and i.get("id") == item_id)]

        if len(items) == initial_len:
            return error_response(404, f'Item "{item_id}" not found for deletion')

        updated_payload = items if is_bare_array else {**current_data, list_key: items}
        write_data_file(file_name, updated_payload)
        return json_response(200, {"message": "Item deleted successfully"})

    return error_response(405, "Method not allowed")


# ====================================================================
# 11. ADMIN INTERFACE & STATIC ASSET SERVING
# ====================================================================
@app.route("/", methods=["GET"])
@app.route("/admin", methods=["GET"])
@app.route("/admin/", methods=["GET"])
def serve_admin():
    resp = send_from_directory(ADMIN_DIR, "index.html")
    resp.headers["Cache-Control"] = "no-cache, must-revalidate"
    return resp


def _safe_static(base_dir: Path, rel_path: str):
    resolved_base = base_dir.resolve()
    target = (resolved_base / rel_path).resolve()
    if resolved_base != target and resolved_base not in target.parents:
        return error_response(403, "Path traversal attempt blocked")
    if not target.exists():
        return make_response("File Not Found", 404, {"Content-Type": "text/plain; charset=utf-8"})
    if target.is_dir():
        return make_response("Directory listing forbidden", 403, {"Content-Type": "text/plain; charset=utf-8"})

    resp = send_from_directory(resolved_base, target.relative_to(resolved_base).as_posix())
    resp.headers["Cache-Control"] = "public, max-age=86400, stale-while-revalidate=604800"
    return resp


@app.route("/images/uploads/<path:rel_path>", methods=["GET"])
def serve_uploads(rel_path: str):
    return _safe_static(FRONTEND_UPLOADS_DIR, rel_path)


@app.route("/images/<path:rel_path>", methods=["GET"])
def serve_images(rel_path: str):
    return _safe_static(FRONTEND_DIR / "public" / "images", rel_path)


@app.route("/pdfs/<path:rel_path>", methods=["GET"])
def serve_pdfs(rel_path: str):
    return _safe_static(FRONTEND_DIR / "public" / "pdfs", rel_path)


@app.route("/assets/<path:rel_path>", methods=["GET"])
def serve_assets(rel_path: str):
    return _safe_static(FRONTEND_DIR / "public" / "assets", rel_path)


@app.errorhandler(404)
def fallback_404(_err):
    if request.path.startswith("/api/"):
        return error_response(404, "Endpoint does not exist")
    return redirect("/admin/", code=302)


if __name__ == "__main__":
    print(
        f"""
=======================================================================
   GREENOVATION HARDENED HEADLESS CMS CONTROL CENTER (FLASK + MONGODB)
-----------------------------------------------------------------------
  * Admin Dashboard      :  http://localhost:{PORT}/admin/
  * Health & Status      :  http://localhost:{PORT}/api/health
  * MongoDB Database     :  {MONGODB_DB_NAME}
  * Auth & RBAC          :  Admin & Super Admin (scrypt + sponsor hash)
  * Super Admin Controls :  Cloudinary Toggle + Access Vault
  * Host Address         :  http://{HOST}:{PORT}
=======================================================================
"""
    )
    app.run(host=HOST, port=PORT, debug=not IS_PROD, use_reloader=not IS_PROD)
