from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class FieldOption(BaseModel):
    model_config = ConfigDict(extra="forbid")

    value: str = Field(max_length=200)
    label: str = Field(max_length=200)


class FieldConstraints(BaseModel):
    model_config = ConfigDict(extra="forbid")

    pattern: str | None = Field(default=None, max_length=200)
    maxlength: int | None = Field(default=None, ge=0, le=100_000)
    min: str | None = Field(default=None, max_length=64)
    max: str | None = Field(default=None, max_length=64)


class FormField(BaseModel):
    model_config = ConfigDict(extra="forbid")

    id: str = Field(default="", max_length=128)
    name: str = Field(default="", max_length=128)
    label: str = Field(default="", max_length=300)
    type: str = Field(max_length=64)
    required: bool = False
    options: list[FieldOption] = Field(default_factory=list, max_length=100)
    disabled: bool = False
    hasValue: bool = False
    constraints: FieldConstraints = Field(default_factory=FieldConstraints)


def canonical_field_id(field: FormField) -> str:
    return field.id.strip() or field.name.strip()


class CollectedAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    field_id: str = Field(max_length=128)
    value: str | bool

    @field_validator("value")
    @classmethod
    def validate_value_length(cls, value: str | bool) -> str | bool:
        if isinstance(value, str) and len(value) > 2000:
            raise ValueError("Answer value must be at most 2000 characters.")
        return value


class ChatMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    role: Literal["user", "assistant"]
    content: str = Field(max_length=2000)


def _validate_unique_non_blank_fields(fields: list[FormField]) -> list[FormField]:
    seen: set[str] = set()
    for field in fields:
        cid = canonical_field_id(field)
        if not cid:
            raise ValueError("Field id must not be blank.")
        if cid in seen:
            raise ValueError(f"Duplicate field id: {cid!r}")
        seen.add(cid)
    return fields


class InterviewTurnRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fields: list[FormField] = Field(min_length=1, max_length=100)
    answers: list[CollectedAnswer] = Field(default_factory=list, max_length=100)
    history: list[ChatMessage] = Field(default_factory=list, max_length=20)
    user_message: str = Field(default="", max_length=2000)

    @field_validator("fields")
    @classmethod
    def validate_field_ids(cls, fields: list[FormField]) -> list[FormField]:
        return _validate_unique_non_blank_fields(fields)


class VoiceSessionRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fields: list[FormField] = Field(min_length=1, max_length=100)

    @field_validator("fields")
    @classmethod
    def validate_field_ids(cls, fields: list[FormField]) -> list[FormField]:
        return _validate_unique_non_blank_fields(fields)


class ExtractedAnswer(BaseModel):
    model_config = ConfigDict(extra="forbid")

    field_id: str
    value: str | bool
    confidence: float = Field(ge=0.0, le=1.0)


class ModelInterviewReply(BaseModel):
    model_config = ConfigDict(extra="forbid")

    answers: list[ExtractedAnswer]
    assistant_message: str = Field(min_length=1)


class InterviewTurnResponse(BaseModel):
    answers: list[ExtractedAnswer]
    assistant_message: str
    missing_required: list[str]
    done: bool
