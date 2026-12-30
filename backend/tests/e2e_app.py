import json
import re
from types import SimpleNamespace
from typing import Any

from app.config import Settings, get_settings
from app.main import COMPLETION_MESSAGE, app, get_groq_client

EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
PHONE_RE = re.compile(r"\b\d{10}\b")
POSTAL_RE = re.compile(r"\b\d{6}\b")
DATE_RE = re.compile(r"\b\d{4}-\d{2}-\d{2}\b")
NAME_CHANGE_RE = re.compile(
    r"(?:change|update)?\s*(?:my\s+)?(?:full\s+)?name\s+(?:to|is)\s+([A-Za-z][A-Za-z\s]{1,40})",
    re.IGNORECASE,
)


def _extract_answers(
    fields: list[dict[str, Any]],
    user_message: str,
) -> list[dict[str, Any]]:
    if not user_message.strip():
        return []

    lowered = user_message.lower()
    fields_by_id = {f["field_id"]: f for f in fields}
    answers: list[dict[str, Any]] = []

    name_match = NAME_CHANGE_RE.search(user_message)
    if name_match and "full-name" in fields_by_id:
        value = re.split(r"[.,;]", name_match.group(1), maxsplit=1)[0].strip()
        if value:
            answers.append(
                {"field_id": "full-name", "value": value, "confidence": 0.99}
            )

    email_match = EMAIL_RE.search(user_message)
    if email_match and "email" in fields_by_id:
        answers.append(
            {"field_id": "email", "value": email_match.group(0), "confidence": 0.99}
        )

    phone_match = PHONE_RE.search(user_message)
    if phone_match and "phone" in fields_by_id:
        answers.append(
            {"field_id": "phone", "value": phone_match.group(0), "confidence": 0.99}
        )

    date_match = DATE_RE.search(user_message)
    if date_match and "dob" in fields_by_id:
        answers.append(
            {"field_id": "dob", "value": date_match.group(0), "confidence": 0.99}
        )

    postal_match = POSTAL_RE.search(user_message)
    if postal_match and "postal-code" in fields_by_id:
        answers.append(
            {
                "field_id": "postal-code",
                "value": postal_match.group(0),
                "confidence": 0.99,
            }
        )

    if "address:" in lowered and "address" in fields_by_id:
        idx = lowered.index("address:") + len("address:")
        addr = user_message[idx:].split(";")[0].strip()
        if addr:
            answers.append({"field_id": "address", "value": addr, "confidence": 0.98})

    if "gender" in fields_by_id:
        for opt in fields_by_id["gender"].get("options", []):
            if re.search(rf"\b{re.escape(opt['value'].lower())}\b", lowered):
                answers.append(
                    {"field_id": "gender", "value": opt["value"], "confidence": 0.99}
                )
                break

    for select_id in ("state", "city", "course"):
        field = fields_by_id.get(select_id)
        if not field or field.get("disabled"):
            continue
        for opt in field.get("options", []):
            if opt["value"].lower() in lowered or opt["label"].lower() in lowered:
                answers.append(
                    {
                        "field_id": select_id,
                        "value": opt["value"],
                        "confidence": 0.99,
                    }
                )
                break

    if "hostel" in lowered and "hostel-required" in fields_by_id:
        answers.append(
            {"field_id": "hostel-required", "value": True, "confidence": 0.98}
        )

    return answers


def _next_prompt(
    fields: list[dict[str, Any]],
    covered_ids: set[str],
) -> str:
    for field in fields:
        fid = field["field_id"]
        if (
            fid == "city"
            and field.get("required")
            and not field.get("disabled")
            and field.get("options")
            and fid not in covered_ids
        ):
            opt_labels = ", ".join(opt["label"] for opt in field["options"])
            return f"Which city do you prefer ({opt_labels})?"

    for field in fields:
        if not field.get("required"):
            continue
        fid = field["field_id"]
        if fid in covered_ids:
            continue
        return f"What is your {field.get('label') or fid}?"
    return COMPLETION_MESSAGE


class DeterministicFakeGroqClient:
    def __init__(self) -> None:
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    def _create(self, **kwargs: Any) -> Any:
        payload = json.loads(kwargs["messages"][1]["content"])
        fields: list[dict[str, Any]] = payload["form_fields"]
        collected = set(payload["already_collected_field_ids"])
        user_message: str = payload["latest_user_message"]

        answers = _extract_answers(fields, user_message)
        covered = collected | {a["field_id"] for a in answers}
        assistant_message = _next_prompt(fields, covered)

        reply = {
            "answers": answers,
            "assistant_message": assistant_message,
        }
        return SimpleNamespace(
            choices=[
                SimpleNamespace(message=SimpleNamespace(content=json.dumps(reply)))
            ]
        )


def _e2e_settings() -> Settings:
    return Settings(
        environment="development",
        divine_access_keys="e2e-test-access-key",
        groq_api_key="e2e-fake-key",
        groq_model="openai/gpt-oss-120b",
        min_answer_confidence=0.7,
    )


_fake_client = DeterministicFakeGroqClient()
app.dependency_overrides[get_settings] = _e2e_settings
app.dependency_overrides[get_groq_client] = lambda: _fake_client
