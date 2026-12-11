import json
from pathlib import Path
import threading

from pymongo import ASCENDING, MongoClient

from .config import (
    DEFAULT_ADMIN_EMAIL,
    DEFAULT_ADMIN_PASSWORD,
    DEFAULT_SUPERADMIN_EMAIL,
    DEFAULT_SUPERADMIN_PASSWORD,
    FRONTEND_DATA_DIR,
    MONGODB_DB_NAME,
    MONGODB_URI,
    ROOT_DIR,
)

mongo_client = MongoClient(MONGODB_URI, serverSelectionTimeoutMS=5000)
db = mongo_client[MONGODB_DB_NAME]
users_col = db["users"]
sessions_col = db["sessions"]
resets_col = db["password_resets"]
settings_col = db["settings"]
submissions_col = db["recruitment_submissions"]
event_submissions_col = db["event_submissions"]
form_destinations_col = db["form_destinations"]
submission_logs_col = db["submission_logs"]
form_challenges_col = db["form_challenges"]
form_sessions_col = db["form_sessions"]
ip_reputation_cache_col = db["ip_reputation_cache"]
form_ip_locks_col = db["form_ip_locks"]
poll_tallies_col = db["poll_tallies"]


_repo_changes_lock = threading.Lock()
_pending_repo_files: dict[str, bool] = {}


def track_repo_file_change(file_path: Path | str, deleted: bool = False) -> str | None:
    resolved_root = ROOT_DIR.resolve()
    resolved_file = Path(file_path).resolve()
    try:
        rel_posix = resolved_file.relative_to(resolved_root).as_posix()
    except ValueError:
        return None
    with _repo_changes_lock:
        _pending_repo_files[rel_posix] = bool(deleted)
    return rel_posix


def consume_pending_repo_changes() -> dict[str, bool]:
    with _repo_changes_lock:
        snapshot = dict(_pending_repo_files)
        _pending_repo_files.clear()
        return snapshot


def restore_pending_repo_changes(changes: dict[str, bool]) -> None:
    if not changes:
        return
    with _repo_changes_lock:
        for rel_path, is_deleted in changes.items():
            # Preserve any newer mutations made while a publish attempt was running
            _pending_repo_files.setdefault(rel_path, is_deleted)


def read_data_file(file_name: str):
    file_path = FRONTEND_DATA_DIR / file_name
    if not file_path.exists():
        return None
    try:
        return json.loads(file_path.read_text(encoding="utf-8"))
    except Exception as err:
        print(f"[Data Integrity Error] Reading {file_name}: {err}")
        return None


def write_data_file(file_name: str, data: object, track_change: bool = True) -> None:
    file_path = FRONTEND_DATA_DIR / file_name
    file_path.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
    if track_change:
        track_repo_file_change(file_path, deleted=False)


def init_database() -> None:
    from .security import (
        auth_hash_digest,
        encrypt_auth_hash,
        generate_auth_hash,
        hash_password,
        utc_now,
    )

    users_col.create_index([("email", ASCENDING)], unique=True)
    try:
        users_col.drop_index("auth_hash_1")
    except Exception:
        pass
    for legacy_user in users_col.find({"auth_hash": {"$exists": True}}):
        raw = legacy_user["auth_hash"]
        users_col.update_one(
            {"_id": legacy_user["_id"]},
            {
                "$set": {
                    "auth_hash_digest": auth_hash_digest(raw),
                    "auth_hash_enc": encrypt_auth_hash(raw),
                },
                "$unset": {"auth_hash": ""},
            },
        )
    users_col.create_index([("auth_hash_digest", ASCENDING)], unique=True)
    sessions_col.create_index([("token_hash", ASCENDING)], unique=True)
    sessions_col.create_index([("expires_at", ASCENDING)], expireAfterSeconds=0)
    resets_col.create_index([("expires_at", ASCENDING)], expireAfterSeconds=0)
    resets_col.create_index([("email", ASCENDING)])
    form_challenges_col.create_index([("challenge_id", ASCENDING)], unique=True)
    form_challenges_col.create_index([("expires_at", ASCENDING)], expireAfterSeconds=0)
    form_sessions_col.create_index([("token_hash", ASCENDING)], unique=True)
    form_sessions_col.create_index([("expires_at", ASCENDING)], expireAfterSeconds=0)
    ip_reputation_cache_col.create_index([("ip", ASCENDING)], unique=True)
    ip_reputation_cache_col.create_index([("expires_at", ASCENDING)], expireAfterSeconds=0)
    form_ip_locks_col.create_index([("lock_key", ASCENDING)], unique=True)
    form_ip_locks_col.create_index([("expires_at", ASCENDING)], expireAfterSeconds=0)
    submissions_col.create_index([("ip", ASCENDING)])
    event_submissions_col.create_index([("eventId", ASCENDING), ("ip", ASCENDING)])
    submission_logs_col.create_index([("scope", ASCENDING), ("ip", ASCENDING)])

    if users_col.count_documents({"role": "super_admin"}) == 0:
        salt_hex, pw_hash = hash_password(DEFAULT_SUPERADMIN_PASSWORD)
        super_hash = generate_auth_hash("super_admin")
        users_col.insert_one(
            {
                "email": DEFAULT_SUPERADMIN_EMAIL,
                "role": "super_admin",
                "password_salt": salt_hex,
                "password_hash": pw_hash,
                "auth_hash_digest": auth_hash_digest(super_hash),
                "auth_hash_enc": encrypt_auth_hash(super_hash),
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
                "auth_hash_digest": auth_hash_digest(admin_hash),
                "auth_hash_enc": encrypt_auth_hash(admin_hash),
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
        write_data_file("site_config.json", site_cfg, track_change=False)

