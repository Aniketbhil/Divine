from typing import Annotated, Any

import httpx
from fastapi import Depends, FastAPI, HTTPException
from fastapi.responses import JSONResponse
from groq import Groq

from app.config import Settings, get_settings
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
from app.voice_session import HttpPostFn, VoiceSessionError, create_voice_session

__all__ = [
    "COMPLETION_MESSAGE",
    "app",
    "get_groq_client",
    "get_voqalize_post",
    "health",
    "interview_turn",
    "voice_session",
]

app = FastAPI(title="Divine Backend")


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


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/interview/turn", response_model=InterviewTurnResponse)
def interview_turn(
    request: InterviewTurnRequest,
    settings: Annotated[Settings, Depends(get_settings)],
    client: Annotated[Any, Depends(get_groq_client)],
) -> InterviewTurnResponse:
    try:
        return run_interview_turn(request, settings, client)
    except (InterviewValidationError, InterviewUpstreamError) as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc


@app.post("/voice/session")
def voice_session(
    request: VoiceSessionRequest,
    settings: Annotated[Settings, Depends(get_settings)],
    http_post: Annotated[HttpPostFn, Depends(get_voqalize_post)],
) -> JSONResponse:
    try:
        data = create_voice_session(request, settings, http_post=http_post)
    except VoiceSessionError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc
    return JSONResponse(content=data)
