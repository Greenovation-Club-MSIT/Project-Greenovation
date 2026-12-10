from flask import Blueprint, request
from pymongo import ASCENDING

from ..config import DEPLOYMENT_TARGETS
from ..db import read_data_file, settings_col, users_col, write_data_file
from ..deploy import (
    get_cloudinary_enabled,
    get_deployment_target,
    get_sync_state_snapshot,
    set_pending_changes,
    start_prod_to_test_sync,
    start_publish_job,
)
from ..security import error_response, format_user_public, get_current_user, json_response, utc_now

superadmin_bp = Blueprint("superadmin", __name__)


@superadmin_bp.route("/api/superadmin/cloudinary", methods=["GET", "PUT"])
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
        set_pending_changes(True)

        target = get_deployment_target()
        auto_pub = body.get("autoPublish", True)
        published_started = start_publish_job(target, user["email"]) if auto_pub else False

        return json_response(
            200,
            {
                "success": True,
                "cloudinaryEnabled": enabled,
                "deploymentTarget": target,
                "publishStarted": published_started,
                "message": (
                    f"Cloudinary {'ON (AVIF)' if enabled else 'OFF (Local)'} — "
                    + (f"deploying to {target.upper()}..." if published_started else "click Publish to push live.")
                ),
            },
        )
    except Exception as err:
        return error_response(400, "Failed to update Cloudinary toggle", err)


@superadmin_bp.route("/api/superadmin/deployment", methods=["GET", "PUT"])
def superadmin_deployment():
    user = get_current_user()
    if not user:
        return error_response(401, "Authentication required")
    if user.get("role") != "super_admin":
        return error_response(403, "Forbidden: only Super Admin can switch deployment environment.")

    if request.method == "GET":
        target = get_deployment_target()
        return json_response(200, {"deploymentTarget": target, **DEPLOYMENT_TARGETS[target]})

    try:
        body = request.get_json(force=True, silent=False) or {}
        target = str(body.get("target") or "").strip().lower()
        if target not in DEPLOYMENT_TARGETS:
            return error_response(400, '"target" must be "prod" or "test"')
        settings_col.update_one(
            {"_id": "global"},
            {"$set": {"deploymentTarget": target, "updatedAt": utc_now(), "updatedBy": user["email"]}},
            upsert=True,
        )
        info = DEPLOYMENT_TARGETS[target]
        return json_response(
            200,
            {
                "success": True,
                "deploymentTarget": target,
                **info,
                "message": f"Deployment target switched to {target.upper()} ({info['projectId']})",
            },
        )
    except Exception as err:
        return error_response(400, "Failed to update deployment target", err)


@superadmin_bp.route("/api/superadmin/sync-prod-to-test", methods=["GET", "POST"])
def superadmin_sync_prod_to_test():
    user = get_current_user()
    if not user:
        return error_response(401, "Authentication required")
    if user.get("role") != "super_admin":
        return error_response(403, "Forbidden: only Super Admin can sync prod to test.")

    if request.method == "GET":
        return json_response(200, get_sync_state_snapshot())

    if not start_prod_to_test_sync(user["email"]):
        return json_response(409, {"error": "Sync already in progress", **get_sync_state_snapshot()})

    return json_response(202, {"success": True, "running": True, "message": "Syncing live prod to testenvironmentgcmsit..."})


@superadmin_bp.route("/api/superadmin/users", methods=["GET"])
def superadmin_list_users():
    user = get_current_user()
    if not user:
        return error_response(401, "Authentication required")
    if user.get("role") != "super_admin":
        return error_response(403, "Forbidden: Super Admin clearance required.")

    docs = list(users_col.find().sort("created_at", ASCENDING))
    return json_response(200, {"users": [format_user_public(d) for d in docs], "total": len(docs)})

