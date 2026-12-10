from pathlib import Path

from flask import Blueprint, make_response, redirect, render_template, send_from_directory

from ..config import FRONTEND_DIR, FRONTEND_UPLOADS_DIR
from ..security import error_response

pages_bp = Blueprint("pages", __name__)


@pages_bp.route("/", methods=["GET"])
def root_redirect():
    return redirect("/admin/", code=302)


@pages_bp.route("/admin", methods=["GET"])
@pages_bp.route("/admin/", methods=["GET"])
def serve_admin_portal():
    resp = make_response(render_template("admin.html", portal_role="admin"))
    resp.headers["Cache-Control"] = "no-cache, must-revalidate"
    return resp


@pages_bp.route("/superadmin", methods=["GET"])
@pages_bp.route("/superadmin/", methods=["GET"])
def serve_superadmin_portal():
    resp = make_response(render_template("admin.html", portal_role="super_admin"))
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


@pages_bp.route("/images/uploads/<path:rel_path>", methods=["GET"])
def serve_uploads(rel_path: str):
    return _safe_static(FRONTEND_UPLOADS_DIR, rel_path)


@pages_bp.route("/images/<path:rel_path>", methods=["GET"])
def serve_images(rel_path: str):
    return _safe_static(FRONTEND_DIR / "public" / "images", rel_path)


@pages_bp.route("/pdfs/<path:rel_path>", methods=["GET"])
def serve_pdfs(rel_path: str):
    return _safe_static(FRONTEND_DIR / "public" / "pdfs", rel_path)


@pages_bp.route("/assets/<path:rel_path>", methods=["GET"])
def serve_assets(rel_path: str):
    return _safe_static(FRONTEND_DIR / "public" / "assets", rel_path)

