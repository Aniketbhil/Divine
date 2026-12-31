import asyncio
import logging
import sys
from collections import deque
from collections.abc import AsyncGenerator
from typing import Any

from groq import Groq
from pydantic import ValidationError
from voqalize.sdk import (
    Action,
    AppEvent,
    AppEvents,
    Brain,
    Finalize,
    RTVIMessage,
    Session,
    Speech,
    SpeechChunk,
    SpeechEnd,
    SpeechStart,
    UserMessage,
    serve,
)

from app.config import Settings, get_settings, validate_production_settings
from app.interview import InterviewUpstreamError
from app.interview_service import InterviewValidationError, run_interview_turn
from app.schemas import (
    ChatMessage,
    CollectedAnswer,
    FieldOption,
    FormField,
    InterviewTurnRequest,
    canonical_field_id,
)
from app.validation import find_sensitive_field_ids

logger = logging.getLogger(__name__)

GREETING_TEXT = (
    "Hi, I'm Divine. I'll help you fill out this form one question at a time."
)
RETRY_MESSAGE = "Sorry, I had trouble processing that. Please try again."
NO_FORM_MESSAGE = "I don't have the form fields yet. Please send them and try again."
SENSITIVE_FIELD_MESSAGE = (
    "I can't help with sensitive fields like passwords, codes, cards, or IDs."
)

SAMPLE_ADMISSION_FIELDS: list[FormField] = [
    FormField(
        id="full-name", name="full_name", label="Full name", type="text", required=True
    ),
    FormField(id="email", name="email", label="Email", type="email", required=True),
    FormField(
        id="phone",
        name="phone",
        label="Phone",
        type="tel",
        required=True,
        constraints={"pattern": r"[0-9]{10}", "maxlength": 10},
    ),
    FormField(
        id="state",
        name="state",
        label="State",
        type="select",
        required=True,
        options=[
            FieldOption(value="Maharashtra", label="Maharashtra"),
            FieldOption(value="Karnataka", label="Karnataka"),
            FieldOption(value="Tamil Nadu", label="Tamil Nadu"),
        ],
    ),
    FormField(
        id="city",
        name="city",
        label="City",
        type="select",
        required=True,
        disabled=True,
        options=[],
    ),
    FormField(
        id="hostel-required",
        name="hostel_required",
        label="Hostel required",
        type="checkbox",
        required=False,
    ),
]


class SetFieldValue(Action, name="set_field_value"):
    field_id: str
    value: str | bool


class FieldsUpdated(AppEvent, name="fields_updated"):
    fields: list[FormField]


EVENTS = AppEvents(FieldsUpdated)


def _validate_form_fields(raw_fields: list[Any]) -> list[FormField] | None:
    if not raw_fields:
        return None
    try:
        parsed = [
            f if isinstance(f, FormField) else FormField.model_validate(f)
            for f in raw_fields
        ]
        # Reuse InterviewTurnRequest uniqueness / non-blank ID rules.
        InterviewTurnRequest(fields=parsed)
    except ValidationError:
        return None

    sensitive_ids = find_sensitive_field_ids(parsed, [])
    if sensitive_ids:
        logger.warning("Refusing sensitive field_ids=%s", sensitive_ids)
        return None
    return parsed


def _build_chat_history(raw_history: list[dict[str, str]]) -> list[ChatMessage]:
    collapsed: list[ChatMessage] = []
    for item in raw_history:
        text = item["text"].strip()
        if not text:
            continue
        role = item["role"]
        if role == "user" and collapsed and collapsed[-1].role == "user":
            merged = f"{collapsed[-1].content} {text}"[:2000]
            collapsed[-1] = ChatMessage(role="user", content=merged)
        elif role in {"user", "assistant"}:
            collapsed.append(ChatMessage(role=role, content=text[:2000]))
    return collapsed[-20:]


class InterviewBrain(Brain):
    def __init__(
        self,
        settings: Settings | None = None,
        groq_client: Any = None,
    ) -> None:
        self.settings = settings if settings is not None else get_settings()
        self.groq_client = groq_client
        self.fields: list[FormField] = []
        self.answers: dict[str, str | bool] = {}
        self.history: list[dict[str, str]] = []
        self._awaiting: deque[dict[str, str]] = deque()
        self._init_rejected = False
        self._duration_task: asyncio.Task[None] | None = None

    async def on_session_start(self, session: Session) -> None:
        if self.settings.voice_max_call_seconds > 0:
            self._duration_task = asyncio.create_task(
                self._enforce_max_duration(session)
            )

        init_data = session.init if isinstance(session.init, dict) else {}
        if "fields" in init_data:
            raw_fields = init_data["fields"]
            validated = (
                _validate_form_fields(raw_fields)
                if isinstance(raw_fields, list)
                else None
            )
            if validated is None:
                self._init_rejected = True
                self.fields = []
            else:
                self.fields = validated
        elif self.settings.voice_sample_form:
            self.fields = [
                field.model_copy(deep=True) for field in SAMPLE_ADMISSION_FIELDS
            ]
            logger.info(
                "session=%s loaded sample form field_ids=%s",
                session.id,
                [canonical_field_id(f) for f in self.fields],
            )

    async def _enforce_max_duration(self, session: Session) -> None:
        try:
            await asyncio.sleep(self.settings.voice_max_call_seconds)
            logger.info("session=%s reached max_duration limit", session.id)
            session.end(reason="max_duration")
        except asyncio.CancelledError:
            pass

    async def on_session_end(self, session: Session) -> None:
        if self._duration_task is not None:
            self._duration_task.cancel()
            self._duration_task = None

    async def greet(self, session: Session) -> str:
        return GREETING_TEXT

    async def on_rtvi(self, session: Session, msg: RTVIMessage) -> None:
        match EVENTS.parse(msg):
            case FieldsUpdated() as event:
                validated = _validate_form_fields(event.fields)
                if validated is None:
                    self._init_rejected = True
                    return
                self._init_rejected = False
                self.fields = validated
                logger.info(
                    "session=%s updated field_ids=%s",
                    session.id,
                    [canonical_field_id(f) for f in validated],
                )

    async def on_user_message(
        self, session: Session, msg: UserMessage
    ) -> AsyncGenerator[Speech]:
        user_text = msg.text.strip()
        if not user_text:
            return

        if self.history and self.history[-1]["role"] == "user":
            self.history[-1]["text"] += f" {user_text}"
        else:
            self.history.append({"role": "user", "text": user_text})

        if self._init_rejected:
            spoken = SENSITIVE_FIELD_MESSAGE
            async for chunk in self._speak_unit(spoken):
                yield chunk
            return

        if not self.fields:
            spoken = NO_FORM_MESSAGE
            async for chunk in self._speak_unit(spoken):
                yield chunk
            return

        request = InterviewTurnRequest(
            fields=list(self.fields),
            answers=[
                CollectedAnswer(field_id=fid, value=val)
                for fid, val in self.answers.items()
            ],
            history=_build_chat_history(self.history[:-1]),
            user_message=user_text,
        )

        # Keep turn atomic: do NOT update self.answers or dispatch actions until
        # run_interview_turn completes without cancellation or error.
        try:
            response = await asyncio.to_thread(
                run_interview_turn,
                request,
                self.settings,
                self.groq_client,
                voice_mode=True,
            )
        except InterviewValidationError:
            logger.warning("session=%s interview validation rejected", session.id)
            async for chunk in self._speak_unit(SENSITIVE_FIELD_MESSAGE):
                yield chunk
            return
        except InterviewUpstreamError:
            logger.warning("session=%s groq interview turn failed", session.id)
            async for chunk in self._speak_unit(RETRY_MESSAGE):
                yield chunk
            return

        applied_ids: list[str] = []
        for answer in response.answers:
            self.answers[answer.field_id] = answer.value
            applied_ids.append(answer.field_id)
            session.dispatch(
                SetFieldValue(field_id=answer.field_id, value=answer.value)
            )

        if applied_ids:
            logger.info("session=%s dispatched field_ids=%s", session.id, applied_ids)

        async for chunk in self._speak_unit(response.assistant_message):
            yield chunk

    async def _speak_unit(self, text: str) -> AsyncGenerator[Speech]:
        if not text:
            return
        unit = {"role": "assistant", "text": text}
        self.history.append(unit)
        self._awaiting.append(unit)
        yield SpeechStart()
        yield SpeechChunk(text)
        yield SpeechEnd()

    async def on_finalize(self, session: Session, fin: Finalize) -> None:
        if not self._awaiting:
            if fin.heard:
                self.history.append({"role": "assistant", "text": fin.heard})
            return

        unit = self._awaiting.popleft()
        if fin.heard:
            unit["text"] = fin.heard
        else:
            self.history = [entry for entry in self.history if entry is not unit]


def get_missing_voice_settings(settings: Settings) -> list[str]:
    missing: list[str] = []
    if not settings.voqalize_agent_secret.strip():
        missing.append("VOQALIZE_AGENT_SECRET")
    if not settings.voqalize_cortex_url.strip():
        missing.append("VOQALIZE_CORTEX_URL")
    if not settings.groq_api_key.strip():
        missing.append("GROQ_API_KEY")
    return missing


async def run_voice_brain(settings: Settings) -> None:
    validate_production_settings(settings)
    missing = get_missing_voice_settings(settings)
    if missing:
        names = ", ".join(missing)
        raise ValueError(
            f"Missing required setting(s): {names}. "
            "Set them in backend/.env or your environment and try again."
        )

    groq_client = Groq(
        api_key=settings.groq_api_key.strip(),
        timeout=settings.groq_timeout_seconds,
    )

    await serve(
        lambda: InterviewBrain(settings=settings, groq_client=groq_client),
        version="0.1.0",
        cortex_url=settings.voqalize_cortex_url.strip(),
        api_key=settings.voqalize_agent_secret.strip(),
    )


async def main(settings: Settings | None = None) -> None:
    resolved = settings if settings is not None else get_settings()
    try:
        await run_voice_brain(resolved)
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        raise SystemExit(1) from exc


if __name__ == "__main__":
    asyncio.run(main())
