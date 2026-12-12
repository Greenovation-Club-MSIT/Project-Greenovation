import hmac
import json
import secrets
from datetime import timedelta, timezone

from flask import Blueprint, request

from ..auth_queue import get_auth_queue_status, queued_auth
from ..config import (
    ACCOUNT_LOCK_SEC,
    EMAIL_RE,
    IS_PROD,
    MASTER_AUTH_HASH,
    MAX_FAILED_LOGINS,
    RESET_TTL_SEC,
    SESSION_TTL_SEC,
    SMTP_HOST,
    SMTP_PASS,
    SMTP_USER,
    VALID_ROLES,
)
from ..db import resets_col, sessions_col, users_col
from ..security import (
    auth_hash_digest,
    check_rate_limit,
    create_session,
    delete_session,
    encrypt_auth_hash,
    error_response,
    format_user_public,
    generate_auth_hash,
    get_auth_token,
    get_client_ip,
    get_current_user,
    hash_password,
    is_strong_password,
    json_response,
    send_reset_email,
    sha256_hex,
    utc_now,
    verify_password,
)

auth_bp = Blueprint("auth", __name__)


def _handle_login(forced_role: str | None = None):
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
    requested_role = str(body.get("role") or forced_role or "").strip().lower()

    if forced_role and requested_role and requested_role != forced_role:
        expected_portal = "/superadmin/" if forced_role == "super_admin" else "/admin/"
        return error_response(403, f"This route only accepts {forced_role} clearance. Use {expected_portal}.")

    role = forced_role or requested_role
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

    if valid_pw and user and not valid_role and forced_role:
        target_portal = "/superadmin/" if user.get("role") == "super_admin" else "/admin/"
        return error_response(403, f"Wrong portal for this account role. Please sign in at {target_portal}.")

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
    # Clear any legacy cookie so sessions stay strictly bound to the active portal tab
    resp.set_cookie("greenovation_session", "", max_age=0, path="/", httponly=True, samesite="Strict")
    return resp


def _handle_register(forced_role: str | None = None):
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
    confirm_password = body.get("confirmPassword")
    target_role = str(forced_role or body.get("role") or "").strip().lower()
    sponsor_hash = str(body.get("sponsorHash") or body.get("authHash") or "").strip()

    if confirm_password is not None and password != str(confirm_password):
        return error_response(400, "Password and Confirm Password do not match.")
    if not EMAIL_RE.match(email):
        return error_response(400, "Please provide a valid email address as username.")
    if target_role not in VALID_ROLES:
        return error_response(400, "Role must be either 'admin' or 'super_admin'.")

    ok_pw, pw_msg = is_strong_password(password)
    if not ok_pw:
        return error_response(400, pw_msg)
    if not sponsor_hash:
        return error_response(403, "Sponsoring Admin or Super Admin authorization hash is required.")

    is_master = bool(MASTER_AUTH_HASH) and hmac.compare_digest(sponsor_hash, MASTER_AUTH_HASH)
    sponsor = None if is_master else users_col.find_one({"auth_hash_digest": auth_hash_digest(sponsor_hash)})
    if not is_master and not sponsor:
        return error_response(403, "Invalid authorization hash.")

    if not is_master and target_role == "super_admin" and sponsor.get("role") != "super_admin":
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
        "auth_hash_digest": auth_hash_digest(new_auth_hash),
        "auth_hash_enc": encrypt_auth_hash(new_auth_hash),
        "created_by": "master_hash" if is_master else sponsor["email"],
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


@auth_bp.route("/api/auth/queue-status", methods=["GET"])
def auth_queue_status():
    return json_response(200, {"queue": get_auth_queue_status()})


@auth_bp.route("/api/auth/login", methods=["POST"])
@queued_auth
def auth_login():
    return _handle_login(None)


@auth_bp.route("/api/admin/auth/login", methods=["POST"])
@queued_auth
def admin_auth_login():
    return _handle_login("admin")


@auth_bp.route("/api/superadmin/auth/login", methods=["POST"])
@queued_auth
def superadmin_auth_login():
    return _handle_login("super_admin")


@auth_bp.route("/api/auth/register", methods=["POST"])
@queued_auth
def auth_register():
    return _handle_register(None)


@auth_bp.route("/api/admin/auth/register", methods=["POST"])
@queued_auth
def admin_auth_register():
    return _handle_register("admin")


@auth_bp.route("/api/superadmin/auth/register", methods=["POST"])
@queued_auth
def superadmin_auth_register():
    return _handle_register("super_admin")


@auth_bp.route("/api/auth/forgot-password", methods=["POST"])
@auth_bp.route("/api/admin/auth/forgot-password", methods=["POST"])
@auth_bp.route("/api/superadmin/auth/forgot-password", methods=["POST"])
@queued_auth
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

    return json_response(
        200,
        {
            "success": True,
            "message": "If an account exists for this email, a 6-digit reset code has been sent (valid 15 minutes).",
            "smtpConfigured": bool(SMTP_HOST and SMTP_USER and SMTP_PASS),
            "emailDispatched": sent_via_smtp,
        },
    )


@auth_bp.route("/api/auth/reset-password", methods=["POST"])
@auth_bp.route("/api/admin/auth/reset-password", methods=["POST"])
@auth_bp.route("/api/superadmin/auth/reset-password", methods=["POST"])
@queued_auth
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


@auth_bp.route("/api/auth/verify", methods=["GET"])
@auth_bp.route("/api/admin/auth/verify", methods=["GET"])
@auth_bp.route("/api/superadmin/auth/verify", methods=["GET"])
@queued_auth
def auth_verify():
    user = get_current_user()
    if not user:
        return json_response(200, {"authenticated": False, "user": None})
    return json_response(200, {"authenticated": True, "user": format_user_public(user)})


@auth_bp.route("/api/auth/me", methods=["GET"])
@auth_bp.route("/api/admin/auth/me", methods=["GET"])
@auth_bp.route("/api/superadmin/auth/me", methods=["GET"])
def auth_me():
    user = get_current_user()
    if not user:
        return error_response(401, "Authentication required")
    return json_response(200, {"user": format_user_public(user)})


@auth_bp.route("/api/auth/rotate-hash", methods=["POST"])
@auth_bp.route("/api/admin/auth/rotate-hash", methods=["POST"])
@auth_bp.route("/api/superadmin/auth/rotate-hash", methods=["POST"])
def auth_rotate_hash():
    user = get_current_user()
    if not user:
        return error_response(401, "Authentication required")
    new_hash = generate_auth_hash(user["role"])
    users_col.update_one(
        {"_id": user["_id"]},
        {"$set": {"auth_hash_digest": auth_hash_digest(new_hash), "auth_hash_enc": encrypt_auth_hash(new_hash)}},
    )
    return json_response(200, {"success": True, "authHash": new_hash})


@auth_bp.route("/api/auth/logout", methods=["POST"])
@auth_bp.route("/api/admin/auth/logout", methods=["POST"])
@auth_bp.route("/api/superadmin/auth/logout", methods=["POST"])
def auth_logout():
    delete_session(get_auth_token())
    resp = json_response(200, {"message": "Session terminated"})
    resp.set_cookie("greenovation_session", "", max_age=0, path="/", httponly=True, samesite="Strict")
    return resp


@auth_bp.route("/api/auth/beacon-leave", methods=["POST"])
@auth_bp.route("/api/admin/auth/beacon-leave", methods=["POST"])
@auth_bp.route("/api/superadmin/auth/beacon-leave", methods=["POST"])
def auth_beacon_leave():
    """Schedule prompt session revocation when the Admin/Super Admin tab closes (grace cancels on F5 reload)."""
    raw_token = get_auth_token()
    if not raw_token:
        raw_body = request.get_data(as_text=True) or ""
        if raw_body:
            try:
                parsed = json.loads(raw_body)
                if isinstance(parsed, dict):
                    raw_token = str(parsed.get("token") or "").strip()
            except Exception:
                pass
    if raw_token:
        sessions_col.update_one(
            {"token_hash": sha256_hex(raw_token)},
            {"$set": {"pending_close_at": utc_now() + timedelta(seconds=6)}},
        )
    resp = json_response(200, {"scheduled": bool(raw_token)})
    resp.set_cookie("greenovation_session", "", max_age=0, path="/", httponly=True, samesite="Strict")
    return resp

