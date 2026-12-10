import mimetypes

from flask import Flask, Response, make_response, redirect, request

from .config import FLASK_SECRET_KEY, IS_PROD, STATIC_DIR, TEMPLATES_DIR
from .db import init_database
from .keep_alive import start_keep_alive
from .routes import register_blueprints
from .security import check_rate_limit, error_response, get_client_ip, resolve_cors_origin
from .vpn_check import prewarm_tor_exit_nodes

mimetypes.add_type("image/webp", ".webp")
mimetypes.add_type("image/avif", ".avif")
mimetypes.add_type("application/javascript", ".js")


def create_app() -> Flask:
    app = Flask(
        __name__,
        template_folder=str(TEMPLATES_DIR),
        static_folder=str(STATIC_DIR),
        static_url_path="/static",
    )
    app.secret_key = FLASK_SECRET_KEY
    app.config["MAX_CONTENT_LENGTH"] = 25 * 1024 * 1024

    init_database()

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
        response.headers["Access-Control-Allow-Headers"] = "Content-Type, Authorization, X-Submission-Token"
        if request.headers.get("Access-Control-Request-Private-Network") == "true":
            response.headers["Access-Control-Allow-Private-Network"] = "true"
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

    @app.errorhandler(413)
    def handle_payload_too_large(_err):
        return error_response(413, "Payload exceeds maximum allowed size (25MB)")

    @app.errorhandler(404)
    def fallback_404(_err):
        if request.path.startswith("/api/"):
            return error_response(404, "Endpoint does not exist")
        if request.path.startswith("/superadmin"):
            return redirect("/superadmin/", code=302)
        return redirect("/admin/", code=302)

    register_blueprints(app)
    start_keep_alive()
    prewarm_tor_exit_nodes()
    return app

