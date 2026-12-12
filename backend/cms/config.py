import base64
import hashlib
import os
import re
import secrets
import time
from pathlib import Path

from cryptography.fernet import Fernet
from dotenv import load_dotenv

BACKEND_DIR = Path(__file__).resolve().parent.parent
ROOT_DIR = BACKEND_DIR.parent
load_dotenv(BACKEND_DIR / ".env")

ENV_NAME = os.environ.get("FLASK_ENV") or os.environ.get("NODE_ENV") or "development"
IS_PROD = ENV_NAME == "production"
PORT = int(os.environ.get("PORT", "8080"))
HOST = os.environ.get("HOST", "0.0.0.0")
START_TIME = time.monotonic()

MONGODB_URI = os.environ.get("MONGODB_URI", "mongodb://localhost:27017")
MONGODB_DB_NAME = os.environ.get("MONGODB_DB_NAME", "greenovation_cms")
MASTER_AUTH_HASH = os.environ.get("MASTER_AUTH_HASH", "").strip()
FLASK_SECRET_KEY = os.environ.get("FLASK_SECRET_KEY") or secrets.token_hex(32)

_KEY_BYTES = hashlib.sha256(str(FLASK_SECRET_KEY).encode("utf-8")).digest()
FERNET = Fernet(base64.urlsafe_b64encode(_KEY_BYTES))

SMTP_HOST = os.environ.get("SMTP_HOST", "").strip()
SMTP_PORT = int(os.environ.get("SMTP_PORT", "587") or 587)
SMTP_USER = os.environ.get("SMTP_USER", "").strip()
SMTP_PASS = os.environ.get("SMTP_PASS", "").strip()
SMTP_FROM = os.environ.get("SMTP_FROM", SMTP_USER or "greeninnovationclubmsit@gmail.com").strip()

DEFAULT_SUPERADMIN_EMAIL = os.environ.get("DEFAULT_SUPERADMIN_EMAIL", "superadmin@greenovation.msit").strip().lower()
DEFAULT_SUPERADMIN_PASSWORD = os.environ.get("DEFAULT_SUPERADMIN_PASSWORD", "Greenovation@2026!")
DEFAULT_ADMIN_EMAIL = os.environ.get("DEFAULT_ADMIN_EMAIL", "admin@greenovation.msit").strip().lower()
DEFAULT_ADMIN_PASSWORD = os.environ.get("DEFAULT_ADMIN_PASSWORD", "Greenovation@2026!")

TEMPLATES_DIR = BACKEND_DIR / "templates"
STATIC_DIR = BACKEND_DIR / "static"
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
COLLECTION_MEDIA_PREFIXES = {
    "events": (FRONTEND_DIR / "public" / "images" / "events", "/images/events"),
    "members": (FRONTEND_DIR / "public" / "images" / "members", "/images/members"),
    "achievements": (FRONTEND_DIR / "public" / "images" / "achievements", "/images/achievements"),
    "magazines": (FRONTEND_DIR / "public" / "images" / "publications", "/images/publications"),
    "publications": (FRONTEND_DIR / "public" / "images" / "publications", "/images/publications"),
    "gallery": (FRONTEND_DIR / "public" / "images" / "gallery", "/images/gallery"),
    "forms": (FRONTEND_DIR / "public" / "images" / "forms", "/images/forms"),
    "pdfs": (FRONTEND_DIR / "public" / "pdfs", "/pdfs"),
    "uploads": (FRONTEND_UPLOADS_DIR, "/images/uploads"),
}
for _dir, _ in COLLECTION_MEDIA_PREFIXES.values():
    _dir.mkdir(parents=True, exist_ok=True)

ALLOWED_UPLOAD_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".gif", ".pdf", ".svg"}

DEPLOYMENT_TARGETS = {
    "prod": {"projectId": "greenovationclubmsit", "url": "https://greenovationclubmsit.pages.dev"},
    "test": {"projectId": "testenvironmentgcmsit", "url": "https://testenvironmentgcmsit.pages.dev"},
}

DEFAULT_ALLOWED_ORIGINS = {
    "http://localhost:3000",
    "http://localhost:8080",
    "http://127.0.0.1:3000",
    "http://127.0.0.1:8080",
    "https://greenovationclubmsit.pages.dev",
    "https://testenvironmentgcmsit.pages.dev",
}
if os.environ.get("ALLOWED_ORIGINS"):
    for _origin in os.environ["ALLOWED_ORIGINS"].split(","):
        _trimmed = _origin.strip()
        if _trimmed:
            DEFAULT_ALLOWED_ORIGINS.add(_trimmed)

LOCALHOST_ORIGIN_RE = re.compile(r"^http://(localhost|127\.0\.0\.1)(:\d+)?$")
EMAIL_RE = re.compile(r"^[^\s@]+@[^\s@]+\.[^\s@]{2,}$")

SESSION_TTL_SEC = 2 * 60 * 60
FORM_SESSION_TTL_SEC = 30 * 60
FORM_CHALLENGE_TTL_SEC = 5 * 60
RESET_TTL_SEC = 15 * 60
MAX_FAILED_LOGINS = 5
ACCOUNT_LOCK_SEC = 15 * 60

PROXYCHECK_API_KEY = os.environ.get("PROXYCHECK_API_KEY", "").strip()
IPINFO_TOKEN = os.environ.get("IPINFO_TOKEN", "").strip()
TURNSTILE_SITE_KEY = os.environ.get("TURNSTILE_SITE_KEY", "").strip()
TURNSTILE_SECRET_KEY = os.environ.get("TURNSTILE_SECRET_KEY", "").strip()
FORM_AUTH_SECRET = (os.environ.get("FORM_AUTH_SECRET") or TURNSTILE_SECRET_KEY or FLASK_SECRET_KEY).strip()

PUBLISH_MODE = os.environ.get("PUBLISH_MODE", "auto").strip().lower()
GITHUB_TOKEN = os.environ.get("GITHUB_TOKEN", "").strip()
GITHUB_REPO = os.environ.get("GITHUB_REPO", "Greenovation-Club-MSIT/Project-Greenovation").strip()
GITHUB_BRANCH = os.environ.get("GITHUB_BRANCH", "main").strip()
GITHUB_WORKFLOW_FILE = os.environ.get("GITHUB_WORKFLOW_FILE", "deploy.yml").strip()

RENDER_EXTERNAL_URL = os.environ.get("RENDER_EXTERNAL_URL", "").strip().rstrip("/")
_raw_keep_alive_url = os.environ.get("KEEP_ALIVE_URL", "").strip()
if _raw_keep_alive_url:
    KEEP_ALIVE_URL = _raw_keep_alive_url
elif RENDER_EXTERNAL_URL:
    KEEP_ALIVE_URL = f"{RENDER_EXTERNAL_URL}/api/health"
elif IS_PROD:
    KEEP_ALIVE_URL = "https://gcmsitbackendcommand.onrender.com/api/health"
else:
    KEEP_ALIVE_URL = ""

_keep_alive_env = os.environ.get("KEEP_ALIVE_ENABLED", "").strip().lower()
if _keep_alive_env in {"1", "true", "yes", "on"}:
    KEEP_ALIVE_ENABLED = True
elif _keep_alive_env in {"0", "false", "no", "off"}:
    KEEP_ALIVE_ENABLED = False
else:
    KEEP_ALIVE_ENABLED = bool(IS_PROD or os.environ.get("RENDER") or RENDER_EXTERNAL_URL)

KEEP_ALIVE_INTERVAL_SECONDS = max(60, int(os.environ.get("KEEP_ALIVE_INTERVAL_SECONDS", "600") or 600))

AUTH_QUEUE_MAX_CONCURRENCY = max(1, int(os.environ.get("AUTH_QUEUE_MAX_CONCURRENCY", "3") or 3))
AUTH_QUEUE_MAX_SIZE = max(1, int(os.environ.get("AUTH_QUEUE_MAX_SIZE", "60") or 60))
AUTH_QUEUE_TIMEOUT_SECONDS = max(1.0, float(os.environ.get("AUTH_QUEUE_TIMEOUT_SECONDS", "25") or 25))

DEFAULT_ALLOWED_ORIGINS.add("https://gcmsitbackendcommand.onrender.com")
if RENDER_EXTERNAL_URL:
    DEFAULT_ALLOWED_ORIGINS.add(RENDER_EXTERNAL_URL)

