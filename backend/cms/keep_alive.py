import threading
import time
import urllib.error
import urllib.request

from .config import KEEP_ALIVE_ENABLED, KEEP_ALIVE_INTERVAL_SECONDS, KEEP_ALIVE_URL
from .security import utc_now

_keep_alive_lock = threading.Lock()
_keep_alive_started = False
_keep_alive_stats: dict = {
    "enabled": KEEP_ALIVE_ENABLED,
    "url": KEEP_ALIVE_URL,
    "intervalSeconds": KEEP_ALIVE_INTERVAL_SECONDS,
    "lastStatus": "idle",
    "lastPingAt": None,
    "lastHttpStatus": None,
    "lastError": None,
    "pingCount": 0,
}


def get_keep_alive_status() -> dict:
    with _keep_alive_lock:
        return dict(_keep_alive_stats)


def ping_health_once(url: str | None = None, timeout: int = 15) -> tuple[bool, int | None, str | None]:
    target_url = (url or KEEP_ALIVE_URL or "").strip()
    if not target_url:
        return False, None, "KEEP_ALIVE_URL is not configured"

    req = urllib.request.Request(
        target_url,
        headers={
            "User-Agent": "GreenovationKeepAlive/1.0",
            "Cache-Control": "no-cache",
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            status_code = getattr(resp, "status", 200)
            resp.read(256)
            ok = 200 <= status_code < 400
            err = None if ok else f"HTTP {status_code}"
    except urllib.error.HTTPError as err_http:
        status_code = err_http.code
        ok = False
        err = f"HTTP {status_code}"
    except Exception as exc:
        status_code = None
        ok = False
        err = str(exc)[:200]

    with _keep_alive_lock:
        _keep_alive_stats.update(
            {
                "lastStatus": "ok" if ok else "error",
                "lastPingAt": utc_now().isoformat(),
                "lastHttpStatus": status_code,
                "lastError": err,
                "pingCount": _keep_alive_stats["pingCount"] + 1,
            }
        )
    return ok, status_code, err


def _keep_alive_loop(stop_event: threading.Event | None = None) -> None:
    initial_delay = min(30, KEEP_ALIVE_INTERVAL_SECONDS)
    if stop_event:
        if stop_event.wait(initial_delay):
            return
    else:
        time.sleep(initial_delay)

    while True:
        ok, status_code, err = ping_health_once()
        if not ok:
            print(f"[KeepAlive] Health ping to {KEEP_ALIVE_URL} failed ({status_code}): {err}")
        if stop_event:
            if stop_event.wait(KEEP_ALIVE_INTERVAL_SECONDS):
                return
        else:
            time.sleep(KEEP_ALIVE_INTERVAL_SECONDS)


def start_keep_alive() -> bool:
    global _keep_alive_started
    if not KEEP_ALIVE_ENABLED or not KEEP_ALIVE_URL:
        return False

    with _keep_alive_lock:
        if _keep_alive_started:
            return False
        _keep_alive_started = True
        _keep_alive_stats.update(
            {
                "enabled": True,
                "url": KEEP_ALIVE_URL,
                "intervalSeconds": KEEP_ALIVE_INTERVAL_SECONDS,
            }
        )

    thread = threading.Thread(target=_keep_alive_loop, name="render-keep-alive", daemon=True)
    thread.start()
    print(f"[KeepAlive] Self-ping active every {KEEP_ALIVE_INTERVAL_SECONDS}s -> {KEEP_ALIVE_URL}")
    return True


if __name__ == "__main__":
    print(f"[KeepAlive Standalone] Pinging {KEEP_ALIVE_URL or '(unset)'} every {KEEP_ALIVE_INTERVAL_SECONDS}s")
    if not KEEP_ALIVE_URL:
        raise SystemExit("Set KEEP_ALIVE_URL or RENDER_EXTERNAL_URL before running standalone keep-alive.")
    while True:
        ok, code, err = ping_health_once()
        print(f"[{utc_now().isoformat()}] ok={ok} status={code} err={err}")
        time.sleep(KEEP_ALIVE_INTERVAL_SECONDS)

