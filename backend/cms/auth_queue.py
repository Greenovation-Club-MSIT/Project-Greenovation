from collections import deque
from contextlib import contextmanager
from functools import wraps
import threading
import time

from flask import Response, make_response

from .config import (
    AUTH_QUEUE_MAX_CONCURRENCY,
    AUTH_QUEUE_MAX_SIZE,
    AUTH_QUEUE_TIMEOUT_SECONDS,
)
from .security import json_response


class AuthQueueFullError(RuntimeError):
    def __init__(self, depth: int, max_size: int):
        super().__init__(f"Authentication queue full ({depth}/{max_size})")
        self.depth = depth
        self.max_size = max_size


class AuthQueueTimeoutError(RuntimeError):
    def __init__(self, wait_seconds: float):
        super().__init__(f"Timed out waiting in authentication queue ({wait_seconds:.1f}s)")
        self.wait_seconds = wait_seconds


class AuthRequestQueue:
    """Bounded FIFO concurrency queue for auth endpoints to prevent RAM/CPU spikes."""

    def __init__(self, max_concurrency: int, max_queue_size: int, timeout_seconds: float):
        self.max_concurrency = max(1, int(max_concurrency))
        self.max_queue_size = max(1, int(max_queue_size))
        self.timeout_seconds = max(0.05, float(timeout_seconds))
        self._lock = threading.Lock()
        self._active = 0
        self._waiters: deque[dict] = deque()
        self._peak_queued = 0
        self._processed_total = 0
        self._queued_total = 0
        self._rejected_total = 0
        self._timed_out_total = 0

    def status(self) -> dict:
        with self._lock:
            return {
                "active": self._active,
                "queued": len(self._waiters),
                "maxConcurrency": self.max_concurrency,
                "maxQueueSize": self.max_queue_size,
                "timeoutSeconds": self.timeout_seconds,
                "peakQueued": self._peak_queued,
                "processedTotal": self._processed_total,
                "queuedTotal": self._queued_total,
                "rejectedTotal": self._rejected_total,
                "timedOutTotal": self._timed_out_total,
            }

    @contextmanager
    def acquire(self):
        waiter = None
        queue_pos = 0
        started_at = time.monotonic()

        with self._lock:
            if not self._waiters and self._active < self.max_concurrency:
                self._active += 1
            elif len(self._waiters) >= self.max_queue_size:
                self._rejected_total += 1
                raise AuthQueueFullError(len(self._waiters), self.max_queue_size)
            else:
                waiter = {"event": threading.Event(), "granted": False}
                self._waiters.append(waiter)
                queue_pos = len(self._waiters)
                self._queued_total += 1
                if queue_pos > self._peak_queued:
                    self._peak_queued = queue_pos

        if waiter is not None:
            waiter["event"].wait(timeout=self.timeout_seconds)
            acquired_via_handoff = False
            with self._lock:
                if waiter["granted"]:
                    acquired_via_handoff = True
                else:
                    try:
                        self._waiters.remove(waiter)
                    except ValueError:
                        pass
                    self._timed_out_total += 1
            if not acquired_via_handoff:
                raise AuthQueueTimeoutError(time.monotonic() - started_at)

        wait_ms = round((time.monotonic() - started_at) * 1000.0, 2)
        try:
            yield {"queued": waiter is not None, "queuePosition": queue_pos, "waitMs": wait_ms}
        finally:
            self._release()

    def _release(self) -> None:
        with self._lock:
            self._active = max(0, self._active - 1)
            self._processed_total += 1
            while self._waiters and self._active < self.max_concurrency:
                next_waiter = self._waiters.popleft()
                self._active += 1
                next_waiter["granted"] = True
                next_waiter["event"].set()


auth_request_queue = AuthRequestQueue(
    max_concurrency=AUTH_QUEUE_MAX_CONCURRENCY,
    max_queue_size=AUTH_QUEUE_MAX_SIZE,
    timeout_seconds=AUTH_QUEUE_TIMEOUT_SECONDS,
)


def get_auth_queue_status() -> dict:
    return auth_request_queue.status()


def queued_auth(fn):
    @wraps(fn)
    def wrapper(*args, **kwargs):
        try:
            with auth_request_queue.acquire() as meta:
                result = fn(*args, **kwargs)
        except AuthQueueFullError:
            resp = json_response(
                503,
                {
                    "error": "Authentication queue is full due to high traffic. Please retry in a few seconds.",
                    "code": "AUTH_QUEUE_FULL",
                    "status": 503,
                    "queue": get_auth_queue_status(),
                },
            )
            resp.headers["Retry-After"] = "3"
            return resp
        except AuthQueueTimeoutError:
            resp = json_response(
                503,
                {
                    "error": "Authentication request waited too long in queue. Please try again.",
                    "code": "AUTH_QUEUE_TIMEOUT",
                    "status": 503,
                    "queue": get_auth_queue_status(),
                },
            )
            resp.headers["Retry-After"] = "3"
            return resp

        resp = make_response(result) if not isinstance(result, Response) else result
        resp.headers["X-Auth-Queue-Position"] = str(meta["queuePosition"])
        resp.headers["X-Auth-Queue-Wait-Ms"] = str(meta["waitMs"])
        return resp

    return wrapper

