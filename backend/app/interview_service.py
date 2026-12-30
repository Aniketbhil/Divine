from typing import Any

from app.config import Settings
from app.interview import call_groq_interview
from app.schemas import InterviewTurnRequest, InterviewTurnResponse
from app.validation import find_sensitive_field_ids, process_model_answers

COMPLETION_MESSAGE = (
    "All required fields are filled. Please review and submit the form yourself."
)


class InterviewValidationError(Exception):
    def __init__(self, status_code: int, detail: str) -> None:
        super().__init__(detail)
        self.status_code = status_code
        self.detail = detail


def run_interview_turn(
    request: InterviewTurnRequest,
    settings: Settings,
    client: Any,
    *,
    voice_mode: bool = False,
) -> InterviewTurnResponse:
    sensitive_ids = find_sensitive_field_ids(request.fields, request.answers)
    if sensitive_ids:
        raise InterviewValidationError(400, "Refusing sensitive field(s) in request.")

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

    model_reply = call_groq_interview(client, settings, request, voice_mode=voice_mode)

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
