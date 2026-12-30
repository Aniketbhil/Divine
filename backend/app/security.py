import hashlib
import hmac
import math
import threading
import time
from collections import deque
from collections.abc import Callable


def key_bucket_id(raw_key: str) -> str:
    return hashlib.sha256(raw_key.encode("utf-8")).hexdigest()[:16]


def verify_bearer_token(
    authorization_header: str | None,
    allowed_keys: list[str],
) -> str | None:
    """Verify Authorization: Bearer <key> in constant time.

    Returns a non-secret hashed bucket ID on success, or None on failure.
    Rejects all requests when allowed_keys is empty.
    """
    if not allowed_keys or not authorization_header:
        return None

    parts = authorization_header.strip().split(" ", 1)
    if len(parts) != 2 or parts[0].lower() != "bearer":
        return None

    provided = parts[1].strip()
    if not provided:
        return None

    provided_bytes = provided.encode("utf-8")
    matched_key: str | None = None
    # Check every configured key without short-circuiting.
    for candidate in allowed_keys:
        if hmac.compare_digest(provided_bytes, candidate.encode("utf-8")):
            matched_key = candidate

    if matched_key is None:
        return None
    return key_bucket_id(matched_key)


class RateLimitExceededError(Exception):
    def __init__(self, retry_after_seconds: int, detail: str) -> None:
        super().__init__(detail)
        self.retry_after_seconds = max(1, retry_after_seconds)
        self.detail = detail


class InMemoryRateLimiter:
    """Single-instance in-memory sliding-window rate limiter.

    Note: limits are per process. Deployments with multiple workers or
    instances should replace this with a shared store such as Redis.
    """

    def __init__(self, clock: Callable[[], float] = time.monotonic) -> None:
        self._clock = clock
        self._lock = threading.Lock()
        self._events: dict[tuple[str, str], deque[float]] = {}

    def clear(self) -> None:
        with self._lock:
            self._events.clear()

    def _check_window(
        self,
        bucket: tuple[str, str],
        limit: int,
        window_seconds: float,
        now: float,
        message: str,
    ) -> None:
        if limit <= 0:
            raise RateLimitExceededError(int(window_seconds), message)

        dq = self._events.setdefault(bucket, deque())
        cutoff = now - window_seconds
        while dq and dq[0] <= cutoff:
            dq.popleft()

        if len(dq) >= limit:
            retry_after = math.ceil(dq[0] + window_seconds - now)
            raise RateLimitExceededError(retry_after, message)

    def _record(self, bucket: tuple[str, str], now: float) -> None:
        self._events.setdefault(bucket, deque()).append(now)

    def check_text_turn(self, key_id: str, limit_per_minute: int) -> None:
        now = self._clock()
        bucket = (key_id, "text_min")
        with self._lock:
            self._check_window(
                bucket,
                limit_per_minute,
                60.0,
                now,
                "Rate limit exceeded for text turns. Please wait and retry.",
            )
            self._record(bucket, now)

    def check_voice_session(
        self,
        key_id: str,
        limit_per_minute: int,
        limit_per_day: int,
    ) -> None:
        now = self._clock()
        min_bucket = (key_id, "voice_min")
        day_bucket = (key_id, "voice_day")
        with self._lock:
            self._check_window(
                min_bucket,
                limit_per_minute,
                60.0,
                now,
                "Rate limit exceeded for voice sessions. Please wait and retry.",
            )
            self._check_window(
                day_bucket,
                limit_per_day,
                86_400.0,
                now,
                "Daily voice session limit reached. Please try again tomorrow.",
            )
            self._record(min_bucket, now)
            self._record(day_bucket, now)
