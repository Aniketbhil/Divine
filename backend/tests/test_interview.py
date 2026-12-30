import json
import logging
from types import SimpleNamespace
from typing import Any

import groq
import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.main import app, get_groq_client, get_rate_limiter
from app.security import InMemoryRateLimiter

SAMPLE_FIELDS = [
    {
        "id": "full-name",
        "name": "full_name",
        "label": "Full name",
        "type": "text",
        "required": True,
        "options": [],
        "disabled": False,
        "constraints": {"maxlength": 100},
    },
    {
        "id": "phone",
        "name": "phone",
        "label": "Phone",
        "type": "tel",
        "required": True,
        "options": [],
        "disabled": False,
        "constraints": {"pattern": "[0-9]{10}", "maxlength": 10},
    },
    {
        "id": "state",
        "name": "state",
        "label": "State",
        "type": "select",
        "required": True,
        "options": [
            {"value": "Maharashtra", "label": "Maharashtra"},
            {"value": "Karnataka", "label": "Karnataka"},
        ],
        "disabled": False,
        "constraints": {},
    },
    {
        "id": "",
        "name": "gender",
        "label": "Gender",
        "type": "radio",
        "required": True,
        "options": [
            {"value": "Female", "label": "Female"},
            {"value": "Male", "label": "Male"},
        ],
        "disabled": False,
        "constraints": {},
    },
    {
        "id": "hostel-required",
        "name": "hostel_required",
        "label": "Hostel required",
        "type": "checkbox",
        "required": False,
        "options": [],
        "disabled": False,
        "constraints": {},
    },
]


class FakeGroqClient:
    def __init__(
        self,
        reply: dict[str, Any] | str | None = None,
        error: Exception | None = None,
    ) -> None:
        self.reply = reply
        self.error = error
        self.calls: list[dict[str, Any]] = []
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    def _create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        if self.error is not None:
            raise self.error
        content = self.reply if isinstance(self.reply, str) else json.dumps(self.reply)
        return SimpleNamespace(
            choices=[SimpleNamespace(message=SimpleNamespace(content=content))]
        )


def make_client(fake_groq: FakeGroqClient) -> TestClient:
    app.dependency_overrides[get_settings] = lambda: Settings(
        _env_file=None,
        divine_access_keys="test-access-key",
        groq_api_key="test-fake-key",
        groq_model="openai/gpt-oss-120b",
        min_answer_confidence=0.7,
    )
    app.dependency_overrides[get_groq_client] = lambda: fake_groq
    app.dependency_overrides[get_rate_limiter] = InMemoryRateLimiter
    return TestClient(app, headers={"Authorization": "Bearer test-access-key"})


@pytest.fixture(autouse=True)
def clear_overrides():
    yield
    app.dependency_overrides.clear()


def test_first_turn_empty_message_uses_strict_json_schema() -> None:
    fake = FakeGroqClient(
        reply={
            "answers": [],
            "assistant_message": "Hi! What is your full name?",
        }
    )
    client = make_client(fake)

    response = client.post(
        "/interview/turn",
        json={
            "fields": SAMPLE_FIELDS,
            "answers": [],
            "history": [],
            "user_message": "",
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["answers"] == []
    assert body["assistant_message"] == "Hi! What is your full name?"
    assert body["missing_required"] == ["full-name", "phone", "state", "gender"]
    assert body["done"] is False

    assert len(fake.calls) == 1
    call = fake.calls[0]
    assert call["model"] == "openai/gpt-oss-120b"
    assert "stream" not in call
    assert "tools" not in call
    rf = call["response_format"]
    assert rf["type"] == "json_schema"
    assert rf["json_schema"]["strict"] is True
    assert rf["json_schema"]["schema"]["additionalProperties"] is False


def test_filters_unknown_invalid_and_low_confidence_answers_and_computes_done() -> None:
    fake = FakeGroqClient(
        reply={
            "answers": [
                {"field_id": "full-name", "value": "Aarav Sharma", "confidence": 0.95},
                {"field_id": "unknown-field", "value": "oops", "confidence": 0.99},
                {"field_id": "phone", "value": "12345", "confidence": 0.99},
                {"field_id": "state", "value": "InvalidState", "confidence": 0.99},
                {"field_id": "gender", "value": "male", "confidence": 0.92},
                {"field_id": "hostel-required", "value": True, "confidence": 0.4},
            ],
            "assistant_message": "Thanks! What is your phone number and state?",
        }
    )
    client = make_client(fake)

    response = client.post(
        "/interview/turn",
        json={
            "fields": SAMPLE_FIELDS,
            "answers": [{"field_id": "state", "value": "Karnataka"}],
            "history": [{"role": "assistant", "content": "What is your name?"}],
            "user_message": "I am Aarav Sharma, male.",
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["answers"] == [
        {"field_id": "full-name", "value": "Aarav Sharma", "confidence": 0.95},
        {"field_id": "gender", "value": "Male", "confidence": 0.92},
    ]
    assert body["missing_required"] == ["phone"]
    assert body["done"] is False


def test_marks_done_when_all_required_fields_are_validly_answered() -> None:
    fake = FakeGroqClient(
        reply={
            "answers": [
                {"field_id": "phone", "value": "9876543210", "confidence": 0.98},
            ],
            "assistant_message": "All required fields are ready. Please review and submit.",
        }
    )
    client = make_client(fake)

    response = client.post(
        "/interview/turn",
        json={
            "fields": SAMPLE_FIELDS,
            "answers": [
                {"field_id": "full-name", "value": "Aarav Sharma"},
                {"field_id": "state", "value": "Maharashtra"},
                {"field_id": "gender", "value": "Male"},
            ],
            "history": [],
            "user_message": "My phone is 9876543210",
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["missing_required"] == []
    assert body["done"] is True


@pytest.mark.parametrize(
    "bad_field",
    [
        {
            "id": "portal-password",
            "name": "portal_password",
            "label": "Password",
            "type": "password",
        },
        {"id": "otp-box", "name": "otp", "label": "One-time code", "type": "text"},
        {"id": "cc-num", "name": "card_number", "label": "Credit card", "type": "text"},
        {
            "id": "gov-id",
            "name": "aadhaar_no",
            "label": "Aadhaar number",
            "type": "text",
        },
    ],
)
def test_refuses_sensitive_fields_before_calling_groq(
    bad_field: dict[str, Any],
) -> None:
    fake = FakeGroqClient(
        reply={"answers": [], "assistant_message": "Should never be called"}
    )
    client = make_client(fake)

    response = client.post(
        "/interview/turn",
        json={
            "fields": [*SAMPLE_FIELDS, bad_field],
            "answers": [],
            "history": [],
            "user_message": "hello",
        },
    )

    assert response.status_code == 400
    assert fake.calls == []


def test_rejects_oversized_history() -> None:
    fake = FakeGroqClient(reply={"answers": [], "assistant_message": "Hi"})
    client = make_client(fake)

    response = client.post(
        "/interview/turn",
        json={
            "fields": SAMPLE_FIELDS,
            "answers": [],
            "history": [{"role": "user", "content": "hi"} for _ in range(21)],
            "user_message": "hello",
        },
    )

    assert response.status_code == 422
    assert fake.calls == []


def test_rejects_extra_value_property_on_form_fields() -> None:
    fake = FakeGroqClient(reply={"answers": [], "assistant_message": "Hi"})
    client = make_client(fake)

    field_with_value = {**SAMPLE_FIELDS[0], "value": "CURRENT_PAGE_VALUE"}
    response = client.post(
        "/interview/turn",
        json={
            "fields": [field_with_value],
            "answers": [],
            "history": [],
            "user_message": "",
        },
    )

    assert response.status_code == 422
    assert fake.calls == []


@pytest.mark.parametrize(
    "bad_fields",
    [
        [],
        [{"id": "", "name": "", "label": "Missing ID", "type": "text"}],
        [{"id": "   ", "name": "  ", "label": "Whitespace ID", "type": "text"}],
        [SAMPLE_FIELDS[0], SAMPLE_FIELDS[0]],
        [
            {"id": "dup-id", "name": "first", "label": "First", "type": "text"},
            {"id": "", "name": "dup-id", "label": "Second", "type": "text"},
        ],
    ],
)
def test_returns_422_for_empty_blank_or_duplicate_field_ids_without_calling_groq(
    bad_fields: list[dict[str, Any]],
) -> None:
    fake = FakeGroqClient(reply={"answers": [], "assistant_message": "Hi"})
    client = make_client(fake)

    response = client.post(
        "/interview/turn",
        json={
            "fields": bad_fields,
            "answers": [],
            "history": [],
            "user_message": "",
        },
    )

    assert response.status_code == 422
    assert fake.calls == []


def test_handles_timeout_rate_limit_and_invalid_reply_without_logging_user_data(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    req_obj = httpx.Request("POST", "https://api.groq.com/openai/v1/chat/completions")
    resp_429 = httpx.Response(429, request=req_obj)

    cases = [
        (FakeGroqClient(error=groq.APITimeoutError(request=req_obj)), 504),
        (
            FakeGroqClient(
                error=groq.RateLimitError(
                    message="rate limited", response=resp_429, body=None
                )
            ),
            429,
        ),
        (FakeGroqClient(reply="not valid json {{{"), 502),
        (FakeGroqClient(reply='{"answers": "wrong-type"}'), 502),
    ]

    for fake, expected_status in cases:
        client = make_client(fake)
        response = client.post(
            "/interview/turn",
            json={
                "fields": SAMPLE_FIELDS,
                "answers": [{"field_id": "full-name", "value": "PRIVATE_ANSWER_XYZ"}],
                "history": [],
                "user_message": "PRIVATE_MESSAGE_ABC",
            },
        )
        assert response.status_code == expected_status
        assert "test-fake-key" not in caplog.text
        assert "PRIVATE_ANSWER_XYZ" not in caplog.text
        assert "PRIVATE_MESSAGE_ABC" not in caplog.text
        assert "test-fake-key" not in response.text


def test_rejects_disabled_field_and_optionless_select_and_keeps_done_false() -> None:
    fields = [
        {
            "id": "state",
            "name": "state",
            "label": "State",
            "type": "select",
            "required": True,
            "options": [{"value": "Maharashtra", "label": "Maharashtra"}],
            "disabled": False,
            "constraints": {},
        },
        {
            "id": "city",
            "name": "city",
            "label": "City",
            "type": "select",
            "required": True,
            "options": [],
            "disabled": True,
            "constraints": {},
        },
        {
            "id": "campus",
            "name": "campus",
            "label": "Campus",
            "type": "select",
            "required": True,
            "options": [{"value": "", "label": "Choose campus"}],
            "disabled": False,
            "constraints": {},
        },
    ]

    fake = FakeGroqClient(
        reply={
            "answers": [
                {"field_id": "state", "value": "Maharashtra", "confidence": 0.99},
                {"field_id": "city", "value": "Pune", "confidence": 0.99},
                {"field_id": "campus", "value": "Choose campus", "confidence": 0.99},
            ],
            "assistant_message": "Got your state.",
        }
    )
    client = make_client(fake)

    response = client.post(
        "/interview/turn",
        json={
            "fields": fields,
            "answers": [{"field_id": "city", "value": "Mumbai"}],
            "history": [],
            "user_message": "Maharashtra, Pune, Choose campus",
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["answers"] == [
        {"field_id": "state", "value": "Maharashtra", "confidence": 0.99}
    ]
    assert body["missing_required"] == ["city", "campus"]
    assert body["done"] is False


def test_treats_has_value_true_as_answered_and_false_as_missing() -> None:
    fields = [
        {
            "id": "email",
            "name": "email",
            "label": "Email",
            "type": "email",
            "required": True,
            "options": [],
            "disabled": False,
            "hasValue": True,
            "constraints": {},
        },
        {
            "id": "phone",
            "name": "phone",
            "label": "Phone",
            "type": "tel",
            "required": True,
            "options": [],
            "disabled": False,
            "hasValue": False,
            "constraints": {"pattern": "[0-9]{10}"},
        },
    ]

    fake = FakeGroqClient(
        reply={
            "answers": [],
            "assistant_message": "Your phone still looks empty or invalid. Please check it.",
        }
    )
    client = make_client(fake)

    response = client.post(
        "/interview/turn",
        json={
            "fields": fields,
            "answers": [],
            "history": [],
            "user_message": "I already typed my phone.",
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["missing_required"] == ["phone"]
    assert body["done"] is False

    sent_payload = json.loads(fake.calls[0]["messages"][1]["content"])
    assert "email" in sent_payload["already_collected_field_ids"]
    assert "phone" not in sent_payload["already_collected_field_ids"]
    system_prompt = fake.calls[0]["messages"][0]["content"]
    assert "hasValue: true" in system_prompt
    assert "hasValue is false" in system_prompt


def test_empty_user_message_when_all_required_filled_skips_groq() -> None:
    fields = [
        {
            "id": "email",
            "name": "email",
            "label": "Email",
            "type": "email",
            "required": True,
            "options": [],
            "disabled": False,
            "hasValue": True,
            "constraints": {},
        },
        {
            "id": "state",
            "name": "state",
            "label": "State",
            "type": "select",
            "required": True,
            "options": [{"value": "Maharashtra", "label": "Maharashtra"}],
            "disabled": False,
            "hasValue": False,
            "constraints": {},
        },
    ]

    fake = FakeGroqClient(reply={"answers": [], "assistant_message": "Should not run"})
    client = make_client(fake)

    response = client.post(
        "/interview/turn",
        json={
            "fields": fields,
            "answers": [{"field_id": "state", "value": "Maharashtra"}],
            "history": [],
            "user_message": "   ",
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body == {
        "answers": [],
        "assistant_message": "All required fields are filled. Please review and submit the form yourself.",
        "missing_required": [],
        "done": True,
    }
    assert fake.calls == []


def test_empty_user_message_with_unfilled_disabled_required_field_still_calls_groq() -> (
    None
):
    fields = [
        {
            "id": "email",
            "name": "email",
            "label": "Email",
            "type": "email",
            "required": True,
            "options": [],
            "disabled": False,
            "hasValue": True,
            "constraints": {},
        },
        {
            "id": "city",
            "name": "city",
            "label": "City",
            "type": "select",
            "required": True,
            "options": [],
            "disabled": True,
            "hasValue": False,
            "constraints": {},
        },
    ]

    fake = FakeGroqClient(
        reply={"answers": [], "assistant_message": "Please pick your state first."}
    )
    client = make_client(fake)

    response = client.post(
        "/interview/turn",
        json={
            "fields": fields,
            "answers": [],
            "history": [],
            "user_message": "",
        },
    )

    assert response.status_code == 200
    body = response.json()
    assert body["done"] is False
    assert body["missing_required"] == ["city"]
    assert len(fake.calls) == 1
