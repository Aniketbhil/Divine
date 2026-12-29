from typing import Annotated, Any

from fastapi import Depends, FastAPI, HTTPException
from groq import Groq

from app.config import Settings, get_settings
from app.interview import InterviewUpstreamError, call_groq_interview
from app.schemas import InterviewTurnRequest, InterviewTurnResponse
from app.validation import find_sensitive_field_ids, process_model_answers

app = FastAPI(title="Divine Backend")

COMPLETION_MESSAGE = (
    "All required fields are filled. Please review and submit the form yourself."
)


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


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}


@app.post("/interview/turn", response_model=InterviewTurnResponse)
def interview_turn(
    request: InterviewTurnRequest,
    settings: Annotated[Settings, Depends(get_settings)],
    client: Annotated[Any, Depends(get_groq_client)],
) -> InterviewTurnResponse:
    sensitive_ids = find_sensitive_field_ids(request.fields, request.answers)
    if sensitive_ids:
        raise HTTPException(
            status_code=400,
            detail="Refusing sensitive field(s) in request.",
        )

    if not request.user_message.strip():
        _, _, already_done = process_model_answers(
            fields=request.fields,
            existing_answers=request.answers,
            candidate_answers=[],
            min_confidence=settings.min_answer_confidence,
        )
        if already_done:
            return InterviewTurnResponse(
                answers=[],
                assistant_message=COMPLETION_MESSAGE,
                missing_required=[],
                done=True,
            )

    try:
        model_reply = call_groq_interview(client, settings, request)
    except InterviewUpstreamError as exc:
        raise HTTPException(status_code=exc.status_code, detail=exc.detail) from exc

    answers, missing_required, done = process_model_answers(
        fields=request.fields,
        existing_answers=request.answers,
        candidate_answers=model_reply.answers,
        min_confidence=settings.min_answer_confidence,
    )

    return InterviewTurnResponse(
        answers=answers,
        assistant_message=model_reply.assistant_message,
        missing_required=missing_required,
        done=done,
    )
