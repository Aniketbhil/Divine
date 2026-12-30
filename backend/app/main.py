import logging
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from typing import Annotated, Any

import httpx
from fastapi import Depends, FastAPI, Header, HTTPException, Request
from fastapi.responses import JSONResponse
from groq import Groq

from app.config import Settings, get_settings, validate_production_settings
from app.interview import InterviewUpstreamError
from app.interview_service import (
    COMPLETION_MESSAGE,
    InterviewValidationError,
    run_interview_turn,
)
from app.schemas import (
    InterviewTurnRequest,
    InterviewTurnResponse,
    VoiceSessionRequest,
)
from app.security import (
    InMemoryRateLimiter,
    RateLimitExceededError,
    verify_bearer_token,
)
from app.voice_session import HttpPostFn, VoiceSessionError, create_voice_session

logger = logging.getLogger(__name__)

__all__ = [
    "COMPLETION_MESSAGE",
    "app",
    "create_app",
    "get_groq_client",
    "get_rate_limiter",
    "get_voqalize_post",
]

_default_rate_limiter = InMemoryRateLimiter()


def get_rate_limiter() -> InMemoryRateLimiter:
    return _default_rate_limiter


def get_groq_client(
    settings: Annotated[Settings, Depends(get_settings)],
) -> Any:
    if not settings.groq_api_key:
        raise HTTPException(
            status_code=503,
            detail="GROQ_API_KEY is not configured.",
        )
    return Groq(
        api_key=settings.groq_api_key,
        timeout=settings.groq_timeout_seconds,
    )


def get_voqalize_post() -> HttpPostFn:
    return httpx.post


def require_access_key(
    settings: Annotated[Settings, Depends(get_settings)],
    authorization: Annotated[str | None, Header()] = None,
) -> str:
    bucket_id = verify_bearer_token(authorization, settings.parsed_access_keys())
    if bucket_id is None:
        raise HTTPException(
            status_code=401,
            detail="Invalid or missing access key.",
            headers={"WWW-Authenticate": "Bearer"},
        )
    return bucket_id


def create_app(settings_override: Settings | None = None) -> FastAPI:
    boot_settings = (
        settings_override if settings_override is not None else get_settings()
    )
    validate_production_settings(boot_settings)

    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        validate_production_settings(
            settings_override if settings_override is not None else get_settings()
        )
        yield

    is_prod = boot_settings.is_production
    fastapi_app = FastAPI(
        title="Divine Backend",
        docs_url=None if is_prod else "/docs",
        redoc_url=None if is_prod else "/redoc",
        openapi_url=None if is_prod else "/openapi.json",
        lifespan=lifespan,
    )

    if settings_override is not None:
        fastapi_app.dependency_overrides[get_settings] = lambda: settings_override

    @fastapi_app.middleware("http")
    async def limit_request_body_size(
        request: Request,
        call_next: Callable[[Request], Any],
    ) -> Any:
        active_settings = fastapi_app.dependency_overrides.get(
            get_settings, get_settings
        )()
        max_bytes = active_settings.max_request_body_bytes

        content_length = request.headers.get("content-length")
        if content_length is not None:
            try:
                if int(content_length) > max_bytes:
                    return JSONResponse(
                        status_code=413,
                        content={"detail": "Request body is too large."},
                    )
            except ValueError:
                return JSONResponse(
                    status_code=400,
                    content={"detail": "Invalid Content-Length header."},
                )

        if request.method in {"POST", "PUT", "PATCH"}:
            body = bytearray()
            async for chunk in request.stream():
                body.extend(chunk)
                if len(body) > max_bytes:
                    return JSONResponse(
                        status_code=413,
                        content={"detail": "Request body is too large."},
                    )
            request._body = bytes(body)

        return await call_next(request)

    @fastapi_app.exception_handler(Exception)
    async def unhandled_exception_handler(
        _request: Request,
        exc: Exception,
    ) -> JSONResponse:
        logger.error("Unhandled error type=%s", type(exc).__name__)
        return JSONResponse(
            status_code=500,
            content={"detail": "Internal server error."},
        )

    @fastapi_app.get("/health")
    def _health() -> dict[str, str]:
        return {"status": "ok"}

    @fastapi_app.post("/interview/turn", response_model=InterviewTurnResponse)
    def _interview_turn(
        request: InterviewTurnRequest,
        settings: Annotated[Settings, Depends(get_settings)],
        client: Annotated[Any, Depends(get_groq_client)],
        key_id: Annotated[str, Depends(require_access_key)],
        limiter: Annotated[InMemoryRateLimiter, Depends(get_rate_limiter)],
    ) -> InterviewTurnResponse:
        try:
            limiter.check_text_turn(key_id, settings.text_turns_per_minute)
        except RateLimitExceededError as exc:
            raise HTTPException(
                status_code=429,
                detail=exc.detail,
                headers={"Retry-After": str(exc.retry_after_seconds)},
            ) from exc

        try:
            return run_interview_turn(request, settings, client)
        except (InterviewValidationError, InterviewUpstreamError) as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc

    @fastapi_app.post("/voice/session")
    def _voice_session(
        request: VoiceSessionRequest,
        settings: Annotated[Settings, Depends(get_settings)],
        http_post: Annotated[HttpPostFn, Depends(get_voqalize_post)],
        key_id: Annotated[str, Depends(require_access_key)],
        limiter: Annotated[InMemoryRateLimiter, Depends(get_rate_limiter)],
    ) -> JSONResponse:
        try:
            limiter.check_voice_session(
                key_id,
                settings.voice_sessions_per_minute,
                settings.voice_sessions_per_day,
            )
        except RateLimitExceededError as exc:
            raise HTTPException(
                status_code=429,
                detail=exc.detail,
                headers={"Retry-After": str(exc.retry_after_seconds)},
            ) from exc

        try:
            data = create_voice_session(request, settings, http_post=http_post)
        except VoiceSessionError as exc:
            raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
        return JSONResponse(content=data)

    return fastapi_app


app = create_app()
