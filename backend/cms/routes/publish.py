import time

from flask import Blueprint, request

from ..config import DEPLOYMENT_TARGETS, FRONTEND_UPLOADS_DIR, START_TIME, VALID_COLLECTIONS
from ..db import mongo_client, read_data_file
from ..auth_queue import get_auth_queue_status
from ..deploy import (
    get_cloudinary_enabled,
    get_deploy_state_snapshot,
    get_deployment_target,
    start_publish_job,
    sync_from_live_target,
)
from ..keep_alive import get_keep_alive_status
from ..security import error_response, get_current_user, json_response, utc_now

publish_bp = Blueprint("publish", __name__)


@publish_bp.route("/api/cloudinary-status", methods=["GET"])
def cloudinary_status():
    return json_response(200, {"cloudinaryEnabled": get_cloudinary_enabled()})


@publish_bp.route("/api/publish", methods=["GET", "POST"])
def api_publish():
    user = get_current_user()
    if not user:
        return error_response(401, "Authentication required")

    target = get_deployment_target()
    if request.method == "GET":
        return json_response(200, {**get_deploy_state_snapshot(), "activeTarget": target, **DEPLOYMENT_TARGETS[target]})

    if target == "prod" and user.get("role") != "super_admin":
        return error_response(403, "Only Super Admin can publish directly to Production. Switch target to Test or ask Super Admin.")

    if not start_publish_job(target, user["email"]):
        return json_response(409, {"error": "A deployment is already in progress", **get_deploy_state_snapshot()})

    info = DEPLOYMENT_TARGETS[target]
    return json_response(
        202,
        {
            "success": True,
            "running": True,
            "deploymentTarget": target,
            **info,
            "message": f"Publishing changes to {target.upper()} ({info['projectId']})...",
        },
    )


@publish_bp.route("/api/sync-from-live", methods=["POST"])
def api_sync_from_live():
    user = get_current_user()
    if not user:
        return error_response(401, "Authentication required")

    target = get_deployment_target()
    result = sync_from_live_target(target, user["email"])
    return json_response(200, result)


@publish_bp.route("/api/health", methods=["GET"])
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
            "keepAlive": get_keep_alive_status(),
            "authQueue": get_auth_queue_status(),
            "edgeFormAuth": True,
        },
    )


@publish_bp.route("/api/stats", methods=["GET"])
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
            "deploymentTarget": get_deployment_target(),
            "publishState": get_deploy_state_snapshot(),
            "timestamp": utc_now().isoformat(),
        },
    )

