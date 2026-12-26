import base64
from datetime import datetime, timedelta, timezone
import http.client
import json
import os
import socket
import ssl
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

from flask import has_request_context, request

from .config import (
    DEPLOYMENT_TARGETS,
    FRONTEND_DATA_DIR,
    GITHUB_BRANCH,
    GITHUB_REPO,
    GITHUB_TOKEN,
    GITHUB_WORKFLOW_FILE,
    PUBLISH_MODE,
    ROOT_DIR,
    VALID_COLLECTIONS,
)
from .db import (
    consume_pending_repo_changes,
    read_data_file,
    restore_pending_repo_changes,
    settings_col,
    write_data_file,
)
from .security import utc_now

_sync_lock = threading.Lock()
_sync_state: dict = {
    "running": False,
    "lastStatus": "idle",
    "lastMessage": "",
    "lastSyncedAt": None,
}
_deploy_state: dict = {
    "running": False,
    "pendingChanges": False,
    "lastStatus": "idle",
    "lastMessage": "",
    "lastPublishedAt": None,
    "lastTarget": None,
}


def get_cloudinary_enabled() -> bool:
    doc = settings_col.find_one({"_id": "global"})
    if doc and "cloudinaryEnabled" in doc:
        return bool(doc["cloudinaryEnabled"])
    site_cfg = read_data_file("site_config.json") or {}
    return bool(site_cfg.get("cloudinaryEnabled", True))


def get_deployment_target() -> str:
    doc = settings_col.find_one({"_id": "global"})
    target = (doc or {}).get("deploymentTarget", "prod")
    return target if target in DEPLOYMENT_TARGETS else "prod"


def set_pending_changes(flag: bool) -> None:
    with _sync_lock:
        _deploy_state["pendingChanges"] = flag


def get_deploy_state_snapshot() -> dict:
    with _sync_lock:
        return dict(_deploy_state)


def get_sync_state_snapshot() -> dict:
    with _sync_lock:
        return dict(_sync_state)


def _fetch_via_anycast_ip(parsed_url: urllib.parse.ParseResult, edge_ip: str, timeout: int = 10) -> bytes:
    ctx = ssl.create_default_context()
    raw_sock = socket.create_connection((edge_ip, 443), timeout=timeout)
    tls_sock = ctx.wrap_socket(raw_sock, server_hostname=parsed_url.hostname)
    conn = http.client.HTTPSConnection(parsed_url.hostname, 443, timeout=timeout, context=ctx)
    conn.sock = tls_sock
    try:
        path = parsed_url.path or "/"
        if parsed_url.query:
            path = f"{path}?{parsed_url.query}"
        conn.request(
            "GET",
            path,
            headers={
                "Host": parsed_url.hostname,
                "Cache-Control": "no-cache",
                "User-Agent": "Mozilla/5.0 (compatible; GreenovationCMS/1.0)",
                "Connection": "close",
            },
        )
        resp = conn.getresponse()
        if resp.status != 200:
            raise RuntimeError(f"HTTP {resp.status}")
        return resp.read()
    finally:
        conn.close()


def fetch_live_json(url: str, fallback_host: str = "greenovationclubmsit.pages.dev", timeout: int = 10):
    headers = {
        "Cache-Control": "no-cache",
        "User-Agent": "Mozilla/5.0 (compatible; GreenovationCMS/1.0)",
    }
    last_err: Exception | None = None
    for attempt in range(2):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                if resp.status != 200:
                    raise RuntimeError(f"HTTP {resp.status}")
                return json.loads(resp.read().decode("utf-8"))
        except Exception as err:
            last_err = err
            if attempt == 0:
                time.sleep(0.35)

    # Fallback: if a Cloudflare anycast IP reset the TLS handshake, route via a healthy Cloudflare edge IP with full SNI/cert verification
    parsed = urllib.parse.urlparse(url)
    candidate_ips: list[str] = []
    for host in (fallback_host, parsed.hostname):
        if not host:
            continue
        try:
            for info in socket.getaddrinfo(host, 443, socket.AF_INET, socket.SOCK_STREAM):
                ip = info[4][0]
                if ip not in candidate_ips:
                    candidate_ips.append(ip)
        except Exception:
            pass

    for edge_ip in candidate_ips:
        try:
            raw = _fetch_via_anycast_ip(parsed, edge_ip, timeout=timeout)
            return json.loads(raw.decode("utf-8"))
        except Exception as err:
            last_err = err

    raise last_err or RuntimeError("Failed to fetch live JSON")


_live_cache_lock = threading.Lock()
_live_collection_cache: dict[tuple[str, str], tuple[float, object]] = {}
_LIVE_CACHE_TTL_SEC = 60.0


def _detect_target_from_request() -> str | None:
    if not has_request_context():
        return None
    for hdr_name in ("Origin", "Referer"):
        raw = str(request.headers.get(hdr_name) or "").strip()
        if not raw:
            continue
        host = (urllib.parse.urlparse(raw).hostname or "").lower()
        if not host:
            continue
        for target_name, info in DEPLOYMENT_TARGETS.items():
            target_host = (urllib.parse.urlparse(info["url"]).hostname or "").lower()
            if host == target_host or host.endswith(f".{target_host}"):
                return target_name
    return None


def _contains_event_id(data: object, expected_id: str) -> bool:
    ev_list = data if isinstance(data, list) else ((data or {}).get("events") if isinstance(data, dict) else [])
    return any(isinstance(e, dict) and e.get("id") == expected_id for e in (ev_list or []))


def _fetch_target_collection_cached(target: str, col_name: str, force_refresh: bool = False):
    file_name = VALID_COLLECTIONS[col_name]
    cache_key = (target, col_name)
    now = time.monotonic()
    if not force_refresh:
        with _live_cache_lock:
            cached = _live_collection_cache.get(cache_key)
            if cached and (now - cached[0]) < _LIVE_CACHE_TTL_SEC:
                return cached[1]
    base_url = DEPLOYMENT_TARGETS[target]["url"]
    data = fetch_live_json(f"{base_url}/data/{file_name}?_t={int(time.time())}", timeout=3)
    with _live_cache_lock:
        _live_collection_cache[cache_key] = (now, data)
    return data


def read_collection_for_request(col_name: str, expected_id: str | None = None):
    file_name = VALID_COLLECTIONS[col_name]
    local_data = read_data_file(file_name)
    req_target = _detect_target_from_request()

    if req_target:
        try:
            data = _fetch_target_collection_cached(req_target, col_name)
            if expected_id and col_name == "events" and not _contains_event_id(data, expected_id):
                data = _fetch_target_collection_cached(req_target, col_name, force_refresh=True)
            if data is not None:
                return data
        except Exception:
            pass

    if expected_id and col_name == "events" and not _contains_event_id(local_data, expected_id):
        for candidate_target in ("test", "prod"):
            try:
                data = _fetch_target_collection_cached(candidate_target, col_name, force_refresh=True)
                if _contains_event_id(data, expected_id):
                    return data
            except Exception:
                pass

    return local_data


def sync_from_live_target(target: str, triggered_by: str) -> dict:
    base_url = DEPLOYMENT_TARGETS[target]["url"]
    synced_files: list[str] = []
    errors: list[str] = []

    for col_name, file_name in VALID_COLLECTIONS.items():
        url = f"{base_url}/data/{file_name}?_t={int(time.time())}"
        try:
            data = fetch_live_json(url)
            write_data_file(file_name, data, track_change=False)
            synced_files.append(col_name)
            if col_name == "site_config" and isinstance(data, dict) and "cloudinaryEnabled" in data:
                settings_col.update_one(
                    {"_id": "global"},
                    {
                        "$set": {
                            "cloudinaryEnabled": bool(data["cloudinaryEnabled"]),
                            "updatedAt": utc_now(),
                            "updatedBy": f"live_sync:{triggered_by}",
                        }
                    },
                    upsert=True,
                )
        except Exception as err:
            errors.append(f"{col_name}: {err}")

    # Also sync static published poll/vote results snapshot if present
    try:
        res_data = fetch_live_json(f"{base_url}/data/results.json?_t={int(time.time())}")
        if isinstance(res_data, dict):
            write_data_file("results.json", res_data, track_change=False)
            synced_files.append("results")
    except Exception:
        pass

    set_pending_changes(False)
    return {
        "success": len(errors) == 0,
        "deploymentTarget": target,
        "sourceUrl": base_url,
        "synced": synced_files,
        "errors": errors,
        "cloudinaryEnabled": get_cloudinary_enabled(),
        "message": f"Synced {len(synced_files)}/{len(VALID_COLLECTIONS)} collections from {target.upper()} ({base_url}).",
    }


def is_github_publish_enabled() -> bool:
    if PUBLISH_MODE == "github":
        return True
    if PUBLISH_MODE == "local":
        return False
    return bool(GITHUB_TOKEN)


def _github_api_request(method: str, api_path: str, payload: dict | None = None, timeout: int = 30) -> tuple[int, dict]:
    if not GITHUB_TOKEN:
        raise RuntimeError("GITHUB_TOKEN is required when publishing via GitHub Actions.")
    if not GITHUB_REPO or "/" not in GITHUB_REPO:
        raise RuntimeError("GITHUB_REPO must be set in owner/repo format (e.g. Greenovation-Club-MSIT/Project-Greenovation).")

    url = f"https://api.github.com/repos/{GITHUB_REPO}{api_path}"
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    headers = {
        "Authorization": f"Bearer {GITHUB_TOKEN}",
        "Accept": "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "GreenovationCMS/1.0",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"

    req = urllib.request.Request(url, data=data, headers=headers, method=method.upper())
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace").strip()
            return resp.status, (json.loads(raw) if raw else {})
    except urllib.error.HTTPError as err:
        err_body = err.read().decode("utf-8", errors="replace")[:400]
        raise RuntimeError(f"GitHub API {method.upper()} {api_path} failed ({err.code}): {err_body}") from err


def _commit_pending_changes_to_github(target: str, triggered_by: str) -> tuple[str | None, int]:
    pending = consume_pending_repo_changes()
    if not pending:
        return None, 0

    try:
        encoded_branch = urllib.parse.quote(GITHUB_BRANCH, safe="/")
        _, ref_data = _github_api_request("GET", f"/git/ref/heads/{encoded_branch}")
        head_sha = ref_data["object"]["sha"]
        _, commit_data = _github_api_request("GET", f"/git/commits/{head_sha}")
        base_tree_sha = commit_data["tree"]["sha"]

        existing_paths: set[str] | None = None
        if any(is_deleted for is_deleted in pending.values()):
            _, full_tree = _github_api_request("GET", f"/git/trees/{base_tree_sha}?recursive=1")
            existing_paths = {item["path"] for item in full_tree.get("tree", []) if "path" in item}

        tree_entries: list[dict] = []
        for rel_posix, is_deleted in pending.items():
            abs_path = (ROOT_DIR / rel_posix).resolve()
            if is_deleted or not abs_path.is_file():
                if existing_paths is None or rel_posix in existing_paths:
                    tree_entries.append({
                        "path": rel_posix,
                        "mode": "100644",
                        "type": "blob",
                        "sha": None,
                    })
                continue

            raw_b64 = base64.b64encode(abs_path.read_bytes()).decode("ascii")
            _, blob_resp = _github_api_request(
                "POST",
                "/git/blobs",
                {"content": raw_b64, "encoding": "base64"},
            )
            tree_entries.append({
                "path": rel_posix,
                "mode": "100644",
                "type": "blob",
                "sha": blob_resp["sha"],
            })

        if not tree_entries:
            return None, 0

        _, new_tree = _github_api_request(
            "POST",
            "/git/trees",
            {"base_tree": base_tree_sha, "tree": tree_entries},
        )
        _, new_commit = _github_api_request(
            "POST",
            "/git/commits",
            {
                "message": f"chore(cms): publish {len(tree_entries)} update(s) to {target.upper()} by {triggered_by}",
                "tree": new_tree["sha"],
                "parents": [head_sha],
            },
        )
        _github_api_request(
            "PATCH",
            f"/git/refs/heads/{encoded_branch}",
            {"sha": new_commit["sha"], "force": False},
        )
        return new_commit["sha"], len(tree_entries)
    except Exception:
        restore_pending_repo_changes(pending)
        raise


def _parse_github_timestamp(ts: str) -> datetime | None:
    if not ts:
        return None
    try:
        return datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None


def _dispatch_and_wait_github_workflow(
    target: str,
    sync_prod_to_test: bool = False,
    status_cb=None,
    timeout_seconds: int = 360,
    poll_interval_seconds: float = 5.0,
) -> dict:
    workflow_id = urllib.parse.quote(GITHUB_WORKFLOW_FILE, safe="")
    dispatch_started_at = datetime.now(timezone.utc) - timedelta(seconds=5)

    _github_api_request(
        "POST",
        f"/actions/workflows/{workflow_id}/dispatches",
        {
            "ref": GITHUB_BRANCH,
            "inputs": {
                "target": target,
                "sync_prod_to_test": bool(sync_prod_to_test),
            },
        },
    )
    if status_cb:
        status_cb(f"Dispatched GitHub Actions workflow for {target.upper()}; waiting for build...")

    deadline = time.monotonic() + timeout_seconds
    tracked_run_id: int | None = None
    query = urllib.parse.urlencode({
        "event": "workflow_dispatch",
        "branch": GITHUB_BRANCH,
        "per_page": 10,
    })

    while time.monotonic() < deadline:
        time.sleep(poll_interval_seconds)
        _, runs_data = _github_api_request("GET", f"/actions/workflows/{workflow_id}/runs?{query}")
        runs = runs_data.get("workflow_runs") or []

        matched_run = None
        if tracked_run_id is not None:
            for r in runs:
                if r.get("id") == tracked_run_id:
                    matched_run = r
                    break
        else:
            for r in runs:
                created = _parse_github_timestamp(str(r.get("created_at") or ""))
                if created and created >= dispatch_started_at:
                    matched_run = r
                    tracked_run_id = r.get("id")
                    break

        if not matched_run:
            continue

        run_status = matched_run.get("status")
        if run_status == "completed":
            conclusion = matched_run.get("conclusion")
            run_url = matched_run.get("html_url") or ""
            if conclusion != "success":
                raise RuntimeError(f"GitHub Actions deploy failed ({conclusion}): {run_url}")
            return matched_run

        if status_cb:
            status_cb(f"GitHub Actions {run_status or 'queued'} for {target.upper()}...")

    raise RuntimeError(f"Timed out waiting for GitHub Actions workflow '{GITHUB_WORKFLOW_FILE}' to finish.")


def _set_deploy_message(msg: str) -> None:
    with _sync_lock:
        _deploy_state["lastMessage"] = msg


def _set_sync_message(msg: str) -> None:
    with _sync_lock:
        _sync_state["lastMessage"] = msg


def _run_publish_job(target: str, triggered_by: str) -> None:
    npx_cmd = "npx.cmd" if os.name == "nt" else "npx"
    npm_cmd = "npm.cmd" if os.name == "nt" else "npm"
    info = DEPLOYMENT_TARGETS[target]
    try:
        if is_github_publish_enabled():
            _set_deploy_message(f"Committing CMS updates to {GITHUB_REPO} ({GITHUB_BRANCH})...")
            commit_sha, count = _commit_pending_changes_to_github(target, triggered_by)
            commit_note = f" (committed {count} file(s) @ {commit_sha[:7]})" if commit_sha else ""
            _set_deploy_message(f"Running GitHub Actions build & deploy to {target.upper()}{commit_note}...")
            _dispatch_and_wait_github_workflow(
                target=target,
                sync_prod_to_test=False,
                status_cb=_set_deploy_message,
            )
        else:
            subprocess.run(
                [npm_cmd, "--prefix", "frontend", "run", "cloudinary:sync"],
                cwd=str(ROOT_DIR),
                capture_output=True,
                text=True,
                timeout=180,
            )

            build_res = subprocess.run(
                [npm_cmd, "--prefix", "frontend", "run", "build"],
                cwd=str(ROOT_DIR),
                capture_output=True,
                text=True,
                timeout=180,
            )
            if build_res.returncode != 0:
                raise RuntimeError(build_res.stderr or build_res.stdout or "Frontend build failed")

            dep_res = subprocess.run(
                [
                    npx_cmd,
                    "-y",
                    "wrangler",
                    "pages",
                    "deploy",
                    "frontend/dist",
                    "--project-name",
                    info["projectId"],
                    "--branch",
                    "main",
                    "--commit-dirty=true",
                ],
                cwd=str(ROOT_DIR),
                capture_output=True,
                text=True,
                timeout=240,
            )
            if dep_res.returncode != 0:
                raise RuntimeError(dep_res.stderr or dep_res.stdout or f"Deploy to {info['projectId']} failed")

        # Automatically sync from the newly deployed live target after publish
        time.sleep(1.5)
        sync_res = sync_from_live_target(target, f"auto_publish:{triggered_by}")

        with _sync_lock:
            _deploy_state.update({
                "running": False,
                "pendingChanges": False,
                "lastStatus": "success",
                "lastTarget": target,
                "lastMessage": (
                    f"Published live to {target.upper()} ({info['url']}) by {triggered_by}. "
                    f"Auto-synced {len(sync_res['synced'])}/{len(VALID_COLLECTIONS)} collections."
                ),
                "lastPublishedAt": utc_now().isoformat(),
            })
    except Exception as err:
        with _sync_lock:
            _deploy_state.update({
                "running": False,
                "lastStatus": "error",
                "lastTarget": target,
                "lastMessage": str(err)[:300],
                "lastPublishedAt": utc_now().isoformat(),
            })


def start_publish_job(target: str, triggered_by: str) -> bool:
    with _sync_lock:
        if _deploy_state["running"]:
            return False
        _deploy_state.update({
            "running": True,
            "lastStatus": "running",
            "lastTarget": target,
            "lastMessage": f"Building & deploying to {target.upper()}...",
        })
    threading.Thread(target=_run_publish_job, args=(target, triggered_by), daemon=True).start()
    return True


def _run_prod_to_test_sync(triggered_by: str) -> None:
    npx_cmd = "npx.cmd" if os.name == "nt" else "npx"
    npm_cmd = "npm.cmd" if os.name == "nt" else "npm"
    prod_url = DEPLOYMENT_TARGETS["prod"]["url"]
    test_project = DEPLOYMENT_TARGETS["test"]["projectId"]
    backup_files: dict[str, bytes] = {}
    try:
        if is_github_publish_enabled():
            _set_sync_message("Dispatching GitHub Actions Prod -> Test sync workflow...")
            _dispatch_and_wait_github_workflow(
                target="test",
                sync_prod_to_test=True,
                status_cb=_set_sync_message,
            )
            with _sync_lock:
                _sync_state.update({
                    "running": False,
                    "lastStatus": "success",
                    "lastMessage": f"Synced live prod to {test_project}.pages.dev via GitHub Actions (by {triggered_by}).",
                    "lastSyncedAt": utc_now().isoformat(),
                })
            return

        for file_name in (*VALID_COLLECTIONS.values(), "results.json"):
            p = FRONTEND_DATA_DIR / file_name
            if p.exists():
                backup_files[file_name] = p.read_bytes()
            try:
                data = fetch_live_json(f"{prod_url}/data/{file_name}?_t={int(time.time())}")
                write_data_file(file_name, data, track_change=False)
            except Exception:
                pass

        build_res = subprocess.run(
            [npm_cmd, "--prefix", "frontend", "run", "build"],
            cwd=str(ROOT_DIR),
            capture_output=True,
            text=True,
            timeout=180,
        )
        if build_res.returncode != 0:
            raise RuntimeError(build_res.stderr or build_res.stdout or "Frontend build failed")

        dep_res = subprocess.run(
            [
                npx_cmd,
                "-y",
                "wrangler",
                "pages",
                "deploy",
                "frontend/dist",
                "--project-name",
                test_project,
                "--branch",
                "main",
                "--commit-dirty=true",
            ],
            cwd=str(ROOT_DIR),
            capture_output=True,
            text=True,
            timeout=240,
        )
        if dep_res.returncode != 0:
            raise RuntimeError(dep_res.stderr or dep_res.stdout or "Cloudflare Pages deploy to test failed")

        with _sync_lock:
            _sync_state.update({
                "running": False,
                "lastStatus": "success",
                "lastMessage": f"Synced live prod to {test_project}.pages.dev (by {triggered_by}).",
                "lastSyncedAt": utc_now().isoformat(),
            })
    except Exception as err:
        with _sync_lock:
            _sync_state.update({
                "running": False,
                "lastStatus": "error",
                "lastMessage": str(err)[:300],
                "lastSyncedAt": utc_now().isoformat(),
            })
    finally:
        for file_name, raw in backup_files.items():
            try:
                (FRONTEND_DATA_DIR / file_name).write_bytes(raw)
            except Exception:
                pass


def start_prod_to_test_sync(triggered_by: str) -> bool:
    with _sync_lock:
        if _sync_state["running"]:
            return False
        _sync_state.update({
            "running": True,
            "lastStatus": "running",
            "lastMessage": "Syncing live prod to testenvironmentgcmsit...",
        })
    threading.Thread(target=_run_prod_to_test_sync, args=(triggered_by,), daemon=True).start()
    return True

