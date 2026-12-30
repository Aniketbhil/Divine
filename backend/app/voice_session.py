import logging
from collections.abc import Callable
from typing import Any

import httpx

from app.config import Settings
from app.schemas import VoiceSessionRequest
from app.validation import find_sensitive_field_ids

logger = logging.getLogger(__name__)

HttpPostFn = Callable[..., httpx.Response]


class VoiceSessionError(Exception):
    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def _extract_error_detail(response: httpx.Response, secret: str) -> str:
    detail = f"Voqalize returned an error (HTTP {response.status_code})."
    try:
        payload = response.json()
    except ValueError:
        return detail

    if isinstance(payload, dict):
        if isinstance(payload.get("info"), str) and payload["info"].strip():
            detail = payload["info"].strip()
        elif isinstance(payload.get("error"), dict):
            msg = payload["error"].get("message")
            if isinstance(msg, str) and msg.strip():
                detail = msg.strip()

    if secret and secret in detail:
        detail = detail.replace(secret, "[REDACTED]")
    return detail


def create_voice_session(
    request: VoiceSessionRequest,
    settings: Settings,
    http_post: HttpPostFn = httpx.post,
) -> dict[str, Any]:
    sensitive_ids = find_sensitive_field_ids(request.fields, [])
    if sensitive_ids:
        logger.warning(
            "Refusing voice session for sensitive field_ids=%s", sensitive_ids
        )
        raise VoiceSessionError(400, "Refusing sensitive field(s) in request.")

    missing: list[str] = []
    if not settings.voqalize_agent_secret.strip():
        missing.append("VOQALIZE_AGENT_SECRET")
    if not settings.voqalize_agent_id.strip():
        missing.append("VOQALIZE_AGENT_ID")
    if missing:
        raise VoiceSessionError(
            503,
            f"Missing required Voqalize setting(s): {', '.join(missing)}.",
        )

    secret = settings.voqalize_agent_secret.strip()
    agent_id = settings.voqalize_agent_id.strip()

    body = {
        "agent_id": agent_id,
        "config": {
            "record": False,
            "idle": {"timeout_ms": settings.voice_idle_timeout_ms},
        },
        "init": {"fields": [field.model_dump() for field in request.fields]},
    }

    try:
        response = http_post(
            settings.voqalize_signal_url,
            headers={
                "Authorization": f"Bearer {secret}",
                "Content-Type": "application/json",
            },
            json=body,
            timeout=settings.voqalize_timeout_seconds,
        )
    except httpx.TimeoutException as exc:
        logger.warning("Voqalize sessions.connect timed out")
        raise VoiceSessionError(504, "Voqalize session request timed out.") from exc
    except httpx.RequestError as exc:
        logger.warning("Voqalize sessions.connect connection failed")
        raise VoiceSessionError(502, "Could not reach Voqalize.") from exc

    if response.status_code >= 400:
        detail = _extract_error_detail(response, secret)
        logger.warning(
            "Voqalize sessions.connect error status=%s", response.status_code
        )
        raise VoiceSessionError(response.status_code, detail)

    try:
        data = response.json()
    except ValueError as exc:
        logger.warning("Voqalize sessions.connect returned invalid JSON")
        raise VoiceSessionError(502, "Voqalize returned an invalid response.") from exc

    if not isinstance(data, dict):
        logger.warning("Voqalize sessions.connect returned non-object JSON")
        raise VoiceSessionError(502, "Voqalize returned an invalid response.")

    return data
