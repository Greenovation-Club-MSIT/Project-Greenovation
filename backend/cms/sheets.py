import base64
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding

SPREADSHEET_ID_RE = re.compile(r"docs\.google\.com/spreadsheets/d/([a-zA-Z0-9-_]+)")
GID_RE = re.compile(r"[#&?]gid=(\d+)")
APPS_SCRIPT_RE = re.compile(r"^https://script\.google\.com/macros/s/", re.IGNORECASE)

_token_cache: dict = {"token": None, "expires_at": 0.0, "client_email": None}


def is_google_sheet_url(url: str | None) -> bool:
    if not url:
        return False
    u = str(url).strip()
    return bool(SPREADSHEET_ID_RE.search(u) or APPS_SCRIPT_RE.match(u))


def parse_google_sheet_url(url: str) -> tuple[str, int | None]:
    m = SPREADSHEET_ID_RE.search(url or "")
    if not m:
        raise ValueError("Invalid Google Sheets link. Expected https://docs.google.com/spreadsheets/d/<ID>/edit...")
    sheet_id = m.group(1)
    gm = GID_RE.search(url or "")
    gid = int(gm.group(1)) if gm else None
    return sheet_id, gid


def _load_service_account() -> dict | None:
    raw = os.environ.get("GOOGLE_SERVICE_ACCOUNT_JSON", "").strip()
    if raw:
        try:
            return json.loads(raw)
        except Exception:
            pass
    file_path = os.environ.get("GOOGLE_SERVICE_ACCOUNT_FILE", "").strip()
    if file_path and Path(file_path).is_file():
        try:
            return json.loads(Path(file_path).read_text(encoding="utf-8"))
        except Exception:
            pass
    default_file = Path(__file__).resolve().parent.parent / "google-service-account.json"
    if default_file.is_file():
        try:
            return json.loads(default_file.read_text(encoding="utf-8"))
        except Exception:
            pass
    return None


def get_sheets_integration_status() -> dict:
    sa = _load_service_account()
    if sa and sa.get("client_email") and sa.get("private_key"):
        return {"configured": True, "clientEmail": sa["client_email"]}
    return {"configured": False, "clientEmail": ""}


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _get_google_access_token() -> str:
    now = time.time()
    if _token_cache["token"] and now < _token_cache["expires_at"] - 60:
        return _token_cache["token"]

    sa = _load_service_account()
    if not sa or not sa.get("client_email") or not sa.get("private_key"):
        raise RuntimeError(
            "Google Sheets Service Account credentials not configured on backend. "
            "Set GOOGLE_SERVICE_ACCOUNT_JSON in backend/.env and share the Google Sheet with its client_email."
        )

    iat = int(now)
    exp = iat + 3600
    header = _b64url(json.dumps({"alg": "RS256", "typ": "JWT"}).encode("utf-8"))
    claims = _b64url(
        json.dumps(
            {
                "iss": sa["client_email"],
                "scope": "https://www.googleapis.com/auth/spreadsheets",
                "aud": sa.get("token_uri", "https://oauth2.googleapis.com/token"),
                "iat": iat,
                "exp": exp,
            }
        ).encode("utf-8")
    )
    signing_input = f"{header}.{claims}".encode("ascii")
    private_key = serialization.load_pem_private_key(sa["private_key"].encode("utf-8"), password=None)
    signature = private_key.sign(signing_input, padding.PKCS1v15(), hashes.SHA256())
    assertion = f"{header}.{claims}.{_b64url(signature)}"

    body = urllib.parse.urlencode(
        {
            "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
            "assertion": assertion,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        sa.get("token_uri", "https://oauth2.googleapis.com/token"),
        data=body,
        headers={"Content-Type": "application/x-www-form-urlencoded"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=15) as resp:
        token_data = json.loads(resp.read().decode("utf-8"))

    _token_cache["token"] = token_data["access_token"]
    _token_cache["expires_at"] = now + int(token_data.get("expires_in", 3600))
    _token_cache["client_email"] = sa["client_email"]
    return _token_cache["token"]


def _sheets_api_request(url: str, token: str, method: str = "GET", payload: dict | None = None) -> dict:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req = urllib.request.Request(
        url,
        data=data,
        method=method,
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=15) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as err:
        detail = err.read().decode("utf-8", errors="ignore")
        raise RuntimeError(f"Google Sheets API error ({err.code}): {detail[:240]}")


def append_submission_to_google_sheet(
    sheet_url: str,
    answers: dict,
    submitted_at: str,
    ordered_headers: list[str] | None = None,
    metadata: dict | None = None,
) -> dict:
    clean_url = str(sheet_url or "").strip()
    meta_info = metadata if isinstance(metadata, dict) else {}
    client_ip = str(meta_info.get("ip") or "")
    country = str(meta_info.get("country") or "Unknown")
    location = str(meta_info.get("location") or "")
    browser = str(meta_info.get("browser") or "")
    source = str(meta_info.get("source") or "")

    # Zero-credentials Google Apps Script Web App support
    if APPS_SCRIPT_RE.match(clean_url):
        req = urllib.request.Request(
            clean_url,
            data=json.dumps({
                "submittedAt": submitted_at,
                "ip": client_ip,
                "country": country,
                "location": location,
                "browser": browser,
                "source": source,
                "headers": ordered_headers or list(answers.keys()),
                "answers": answers,
            }).encode("utf-8"),
            headers={
                "Content-Type": "application/json",
                "User-Agent": "Mozilla/5.0 (compatible; GreenovationCMS/1.0)",
            },
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=15) as resp:
            if resp.status >= 400:
                raise RuntimeError(f"Apps Script webhook returned HTTP {resp.status}")
        return {"target": "apps_script"}

    spreadsheet_id, gid = parse_google_sheet_url(clean_url)
    token = _get_google_access_token()

    meta = _sheets_api_request(
        f"https://sheets.googleapis.com/v4/spreadsheets/{spreadsheet_id}?fields=sheets.properties",
        token,
    )
    sheets = meta.get("sheets") or []
    sheet_title = None
    if gid is not None:
        for s in sheets:
            props = s.get("properties") or {}
            if props.get("sheetId") == gid:
                sheet_title = props.get("title")
                break
    if not sheet_title and sheets:
        sheet_title = (sheets[0].get("properties") or {}).get("title") or "Sheet1"
    sheet_title = sheet_title or "Sheet1"

    safe_title = urllib.parse.quote(f"'{sheet_title}'!1:1")
    row1 = _sheets_api_request(
        f"https://sheets.googleapis.com/v4/spreadsheets/{spreadsheet_id}/values/{safe_title}",
        token,
    )
    existing_headers = (row1.get("values") or [[]])[0] if row1.get("values") else []

    headers = list(existing_headers) if existing_headers else ["Submitted At", "IP Address", "Country", "Location", "Browser", "Source"]
    for sys_col in ("Submitted At", "IP Address", "Country", "Location", "Browser", "Source"):
        if sys_col not in headers:
            headers.append(sys_col)
    desired_cols = ordered_headers or list(answers.keys())
    for col in desired_cols:
        if col not in headers:
            headers.append(col)
    for col in answers.keys():
        if col not in headers:
            headers.append(col)

    rows_to_append: list[list[str]] = []
    if not existing_headers:
        rows_to_append.append(headers)

    row_values = []
    for col in headers:
        if col == "Submitted At":
            row_values.append(submitted_at)
        elif col == "IP Address":
            row_values.append(client_ip)
        elif col == "Country":
            row_values.append(country)
        elif col == "Location":
            row_values.append(location)
        elif col == "Browser":
            row_values.append(browser)
        elif col == "Source":
            row_values.append(source)
        else:
            val = answers.get(col, "")
            row_values.append(", ".join(val) if isinstance(val, list) else str(val))
    rows_to_append.append(row_values)

    append_range = urllib.parse.quote(f"'{sheet_title}'!A1")
    _sheets_api_request(
        f"https://sheets.googleapis.com/v4/spreadsheets/{spreadsheet_id}/values/{append_range}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS",
        token,
        method="POST",
        payload={"values": rows_to_append},
    )
    return {"target": "google_sheets", "spreadsheetId": spreadsheet_id, "sheetTitle": sheet_title}

