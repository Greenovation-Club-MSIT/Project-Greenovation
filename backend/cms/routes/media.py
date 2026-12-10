import base64
import re
import secrets
import time
from datetime import datetime, timezone
from pathlib import Path

from flask import Blueprint, request

from ..config import ALLOWED_UPLOAD_EXTS, COLLECTION_MEDIA_PREFIXES, FRONTEND_UPLOADS_DIR
from ..db import track_repo_file_change
from ..deploy import set_pending_changes
from ..security import check_rate_limit, error_response, get_client_ip, get_current_user, json_response, validate_magic_bytes

media_bp = Blueprint("media", __name__)


@media_bp.route("/api/media", methods=["GET"])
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


@media_bp.route("/api/media/<path:raw_name>", methods=["DELETE"])
def delete_media(raw_name: str):
    if not get_current_user():
        return error_response(401, "Administrative authorization required to delete assets")

    try:
        file_name = Path(raw_name).name
        target_path = (FRONTEND_UPLOADS_DIR / file_name).resolve()
        if FRONTEND_UPLOADS_DIR.resolve() not in target_path.parents or not target_path.is_file():
            return error_response(404, "Media asset not found")

        target_path.unlink()
        track_repo_file_change(target_path, deleted=True)
        set_pending_changes(True)
        return json_response(200, {"message": f'Asset "{file_name}" removed successfully', "name": file_name})
    except Exception as err:
        return error_response(500, "Error deleting asset", err)


@media_bp.route("/api/upload", methods=["POST"])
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
        target = str(body.get("target") or body.get("collection") or "uploads").strip().lower()
        if not filename or not data:
            return error_response(400, 'Both "filename" and "data" (Base64) are required')

        ext = Path(filename).suffix.lower()
        if ext not in ALLOWED_UPLOAD_EXTS:
            return error_response(400, f'File type "{ext}" is not permitted for security reasons')

        if ext == ".pdf" and target in ("magazines", "publications", "uploads", "pdfs"):
            target = "pdfs"

        dest_dir, web_prefix = COLLECTION_MEDIA_PREFIXES.get(target, COLLECTION_MEDIA_PREFIXES["uploads"])
        dest_dir.mkdir(parents=True, exist_ok=True)

        base64_str = re.sub(r"^data:[A-Za-z0-9.+-]+/[A-Za-z0-9.+-]+;base64,", "", str(data))
        file_bytes = base64.b64decode(base64_str)

        if not validate_magic_bytes(file_bytes, ext):
            return error_response(400, f'File signature mismatch for "{ext}". Possible counterfeit file.')

        stem = Path(filename).stem
        clean_base = re.sub(r"[^a-zA-Z0-9_-]", "_", stem)[:48]
        unique_suffix = f"{int(time.time() * 1000)}_{secrets.token_hex(4)}"
        final_name = f"{clean_base}_{unique_suffix}{ext}"
        target_path = (dest_dir / final_name).resolve()

        if dest_dir.resolve() not in target_path.parents:
            return error_response(403, "Path traversal detected")

        target_path.write_bytes(file_bytes)
        track_repo_file_change(target_path, deleted=False)
        set_pending_changes(True)

        return json_response(
            201,
            {
                "success": True,
                "message": "Asset uploaded and verified",
                "name": final_name,
                "url": f"{web_prefix}/{final_name}",
                "folder": f"{web_prefix}/",
                "size": len(file_bytes),
            },
        )
    except Exception as err:
        return error_response(500, "File processing failed", err)

