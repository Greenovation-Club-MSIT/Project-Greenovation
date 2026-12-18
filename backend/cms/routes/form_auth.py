from concurrent.futures import ThreadPoolExecutor
import json
from datetime import timezone

from flask import Blueprint, request

from ..auth_queue import get_auth_queue_status, queued_auth
from ..form_auth import (
    create_form_challenge,
    get_form_policy,
    get_submission_token_from_request,
    has_ip_submitted,
    is_suspicious_user_agent,
    terminate_form_session,
    validate_form_session,
    verify_form_challenge,
)
from ..security import check_rate_limit, error_response, get_client_ip, json_response, utc_now
from ..vpn_check import check_vpn_or_proxy

form_auth_bp = Blueprint("form_auth", __name__)


@form_auth_bp.route("/api/form-auth/queue-status", methods=["GET"])
def form_auth_queue_status():
    return json_response(200, {"queue": get_auth_queue_status()})


@form_auth_bp.route("/api/form-auth/ip-check", methods=["GET"])
def form_auth_ip_check():
    """Lightweight un-queued IP submission check used by Cloudflare Edge when oneSubmissionPerIp is enabled."""
    scope = str(request.args.get("scope") or "").strip()
    if not scope or scope == "general":
        return json_response(200, {"scope": scope or "general", "alreadySubmitted": False})
    client_ip = get_client_ip()
    return json_response(200, {"scope": scope, "alreadySubmitted": bool(has_ip_submitted(scope, client_ip))})


@form_auth_bp.route("/api/form-auth/status", methods=["GET"])
@queued_auth
def form_auth_status():
    client_ip = get_client_ip()
    user_agent = request.headers.get("User-Agent") or ""
    scope = str(request.args.get("scope") or "").strip()

    token = get_submission_token_from_request()
    session_doc, _ = validate_form_session(token, client_ip, user_agent)

    expires_ms = None
    remaining_sec = 0
    if session_doc:
        exp = session_doc.get("expires_at")
        if exp is not None:
            if exp.tzinfo is None:
                exp = exp.replace(tzinfo=timezone.utc)
            expires_ms = int(exp.timestamp() * 1000)
            remaining_sec = max(0, int((exp - utc_now()).total_seconds()))

    scope_state = None
    if scope:
        policy = get_form_policy(scope)
        already_submitted = bool(policy.get("oneSubmissionPerIp") and has_ip_submitted(scope, client_ip))
        vpn_blocked = False
        vpn_reason = ""
        if policy.get("blockVpn"):
            vpn_res = check_vpn_or_proxy(client_ip, request.headers, str(request.args.get("tz") or "").strip())
            vpn_blocked = bool(vpn_res.get("isVpn"))
            vpn_reason = str(vpn_res.get("reason") or "")
        scope_state = {
            "scope": scope,
            "oneSubmissionPerIp": bool(policy.get("oneSubmissionPerIp")),
            "blockVpn": bool(policy.get("blockVpn")),
            "alreadySubmitted": already_submitted,
            "vpnBlocked": vpn_blocked,
            "vpnReason": vpn_reason,
        }

    return json_response(
        200,
        {
            "authenticated": bool(session_doc),
            "expiresAt": expires_ms,
            "remainingSeconds": remaining_sec,
            "scopeState": scope_state,
        },
    )


@form_auth_bp.route("/api/form-auth/challenge", methods=["POST"])
@queued_auth
def form_auth_challenge():
    client_ip = get_client_ip()
    limited, retry_after = check_rate_limit(client_ip, "form_auth_challenge", 30, 60)
    if limited:
        resp = error_response(429, f"Too many verification requests. Try again in {retry_after}s.")
        resp.headers["Retry-After"] = str(retry_after)
        return resp

    user_agent = request.headers.get("User-Agent") or ""
    ua_bad, ua_reason = is_suspicious_user_agent(user_agent)
    if ua_bad:
        return json_response(403, {"error": ua_reason, "code": "BOT_DETECTED", "status": 403})

    body = request.get_json(force=True, silent=True) or {}
    if not isinstance(body, dict):
        body = {}

    if body.get("honeypot") or body.get("website") or body.get("fax"):
        return json_response(403, {"error": "Automated bot activity detected.", "code": "BOT_DETECTED", "status": 403})

    scope = str(body.get("scope") or "general").strip()
    policy = get_form_policy(scope)
    if scope and scope != "general":
        if not policy.get("exists"):
            return error_response(404, "Target form does not exist.")
        if not policy.get("isOpen"):
            return error_response(403, "This form is currently closed.")

    if policy.get("blockVpn"):
        browser_tz = str(body.get("timezone") or (body.get("telemetry") or {}).get("timezone") or "").strip()
        vpn_res = check_vpn_or_proxy(client_ip, request.headers, browser_tz)
        if vpn_res.get("isVpn"):
            return json_response(
                403,
                {
                    "error": "VPN, Proxy, or Tor connections are blocked for this form. Disable your VPN/proxy and try again.",
                    "code": "VPN_BLOCKED",
                    "detail": vpn_res.get("reason", ""),
                    "status": 403,
                },
            )

    if policy.get("oneSubmissionPerIp") and has_ip_submitted(scope, client_ip):
        return json_response(
            409,
            {
                "error": "Only 1 submission per IP address is allowed for this form. A submission from your IP has already been recorded.",
                "code": "DUPLICATE_IP_SUBMISSION",
                "status": 409,
            },
        )

    challenge = create_form_challenge(client_ip, user_agent, scope)
    return json_response(200, challenge)


@form_auth_bp.route("/api/form-auth/verify", methods=["POST"])
@queued_auth
def form_auth_verify():
    client_ip = get_client_ip()
    limited, retry_after = check_rate_limit(client_ip, "form_auth_verify", 20, 60)
    if limited:
        resp = error_response(429, f"Too many verification attempts. Try again in {retry_after}s.")
        resp.headers["Retry-After"] = str(retry_after)
        return resp

    user_agent = request.headers.get("User-Agent") or ""
    ua_bad, ua_reason = is_suspicious_user_agent(user_agent)
    if ua_bad:
        return json_response(403, {"error": ua_reason, "code": "BOT_DETECTED", "status": 403})

    try:
        body = request.get_json(force=True, silent=False) or {}
    except Exception as err:
        return error_response(400, "Malformed verification payload.", err)

    scope = str(body.get("scope") or "general").strip()
    policy = get_form_policy(scope)
    if scope and scope != "general":
        if not policy.get("exists"):
            return error_response(404, "Target form does not exist.")
        if not policy.get("isOpen"):
            return error_response(403, "This form is currently closed.")

    if policy.get("oneSubmissionPerIp") and has_ip_submitted(scope, client_ip):
        return json_response(
            409,
            {
                "error": "Only 1 submission per IP address is allowed for this form.",
                "code": "DUPLICATE_IP_SUBMISSION",
                "status": 409,
            },
        )

    honeypot = str(body.get("honeypot") or body.get("website") or body.get("fax") or "").strip()
    verify_kwargs = {
        "challenge_id": str(body.get("challengeId") or ""),
        "turnstile_token": str(body.get("turnstileToken") or ""),
        "honeypot": honeypot,
        "telemetry": body.get("telemetry"),
        "client_ip": client_ip,
        "user_agent": user_agent,
        "pow_nonce": str(body.get("powNonce") or ""),
        "solve_ms": body.get("solveMs") or 0,
    }

    if policy.get("blockVpn"):
        headers_snapshot = dict(request.headers)
        browser_tz = str(body.get("timezone") or (body.get("telemetry") or {}).get("timezone") or "").strip()
        with ThreadPoolExecutor(max_workers=2) as pool:
            vpn_fut = pool.submit(check_vpn_or_proxy, client_ip, headers_snapshot, browser_tz)
            verify_fut = pool.submit(verify_form_challenge, **verify_kwargs)
            vpn_res = vpn_fut.result()
            if vpn_res.get("isVpn"):
                return json_response(
                    403,
                    {
                        "error": "VPN, Proxy, or Tor connections are blocked for this form. Disable your VPN/proxy and try again.",
                        "code": "VPN_BLOCKED",
                        "detail": vpn_res.get("reason", ""),
                        "status": 403,
                    },
                )
            status_code, payload = verify_fut.result()
    else:
        status_code, payload = verify_form_challenge(**verify_kwargs)

    if status_code >= 400:
        payload["status"] = status_code
    return json_response(status_code, payload)


@form_auth_bp.route("/api/form-auth/terminate", methods=["POST"])
@queued_auth
def form_auth_terminate():
    token = get_submission_token_from_request()
    if not token:
        raw_body = request.get_data(as_text=True) or ""
        if raw_body:
            try:
                parsed = json.loads(raw_body)
                if isinstance(parsed, dict):
                    token = str(parsed.get("token") or parsed.get("sessionToken") or "").strip()
            except Exception:
                token = str(request.form.get("token") or "").strip()

    terminated = terminate_form_session(token)
    return json_response(200, {"success": True, "terminated": terminated, "message": "Session terminated."})

