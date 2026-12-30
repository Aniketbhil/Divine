import asyncio
import json
import logging
from types import SimpleNamespace
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.main import (
    app,
    create_app,
    get_groq_client,
    get_rate_limiter,
    get_voqalize_post,
)
from app.security import InMemoryRateLimiter, verify_bearer_token
from app.voice.interview_brain import InterviewBrain

MINIMAL_FIELDS = [
    {
        "id": "full-name",
        "name": "full_name",
        "label": "Full name",
        "type": "text",
        "required": True,
        "options": [],
        "disabled": False,
        "hasValue": False,
        "constraints": {},
    }
]


class _FakeGroq:
    def __init__(self) -> None:
        self.calls = 0
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    def _create(self, **kwargs: Any) -> Any:
        self.calls += 1
        return SimpleNamespace(
            choices=[
                SimpleNamespace(
                    message=SimpleNamespace(
                        content=json.dumps(
                            {
                                "answers": [],
                                "assistant_message": "What is your name?",
                            }
                        )
                    )
                )
            ]
        )


@pytest.fixture(autouse=True)
def clear_overrides():
    yield
    app.dependency_overrides.clear()


def _configure(
    fake_groq: Any | None = None,
    fake_post: Any | None = None,
    limiter: InMemoryRateLimiter | None = None,
    **setting_overrides: Any,
) -> TestClient:
    defaults: dict[str, Any] = {
        "_env_file": None,
        "divine_access_keys": "key-alpha, key-beta",
        "groq_api_key": "fake-groq-key",
        "voqalize_agent_secret": "sk_fake_voq",
        "voqalize_agent_id": "agent_123",
    }
    defaults.update(setting_overrides)
    app.dependency_overrides[get_settings] = lambda: Settings(**defaults)
    app.dependency_overrides[get_groq_client] = lambda: fake_groq or _FakeGroq()
    app.dependency_overrides[get_voqalize_post] = lambda: (
        fake_post or (lambda *a, **kw: httpx.Response(200, json={"session_id": "s1"}))
    )
    app.dependency_overrides[get_rate_limiter] = lambda: (
        limiter or InMemoryRateLimiter()
    )
    return TestClient(app, raise_server_exceptions=False)


def test_health_is_public_while_endpoints_require_valid_bearer_key(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    fake_groq = _FakeGroq()
    client = _configure(fake_groq=fake_groq)

    assert client.get("/health").status_code == 200

    for path, body in [
        ("/interview/turn", {"fields": MINIMAL_FIELDS, "user_message": "hi"}),
        ("/voice/session", {"fields": MINIMAL_FIELDS}),
    ]:
        # Missing header
        assert client.post(path, json=body).status_code == 401
        # Wrong scheme
        assert (
            client.post(
                path, json=body, headers={"Authorization": "Basic key-alpha"}
            ).status_code
            == 401
        )
        # Wrong key
        assert (
            client.post(
                path, json=body, headers={"Authorization": "Bearer wrong-key"}
            ).status_code
            == 401
        )
        # Valid key #1 and #2
        assert (
            client.post(
                path, json=body, headers={"Authorization": "Bearer key-alpha"}
            ).status_code
            == 200
        )
        assert (
            client.post(
                path, json=body, headers={"Authorization": "Bearer key-beta"}
            ).status_code
            == 200
        )

    assert "key-alpha" not in caplog.text
    assert "key-beta" not in caplog.text
    assert "wrong-key" not in caplog.text


def test_rejects_all_requests_when_no_access_keys_configured() -> None:
    client = _configure(divine_access_keys="   ,  ")
    assert client.get("/health").status_code == 200
    assert (
        client.post(
            "/interview/turn",
            json={"fields": MINIMAL_FIELDS, "user_message": "hi"},
            headers={"Authorization": "Bearer anything"},
        ).status_code
        == 401
    )
    assert verify_bearer_token("Bearer anything", []) is None


def test_per_key_text_rate_limit_and_independent_buckets() -> None:
    now = [100.0]
    limiter = InMemoryRateLimiter(clock=lambda: now[0])
    client = _configure(limiter=limiter, text_turns_per_minute=2)
    payload = {"fields": MINIMAL_FIELDS, "user_message": "hello"}

    h_alpha = {"Authorization": "Bearer key-alpha"}
    h_beta = {"Authorization": "Bearer key-beta"}

    assert (
        client.post("/interview/turn", json=payload, headers=h_alpha).status_code == 200
    )
    assert (
        client.post("/interview/turn", json=payload, headers=h_alpha).status_code == 200
    )
    r_limited = client.post("/interview/turn", json=payload, headers=h_alpha)
    assert r_limited.status_code == 429
    assert "Retry-After" in r_limited.headers

    # Independent bucket for second key.
    assert (
        client.post("/interview/turn", json=payload, headers=h_beta).status_code == 200
    )

    # After 60s window expires, alpha is allowed again.
    now[0] += 61.0
    assert (
        client.post("/interview/turn", json=payload, headers=h_alpha).status_code == 200
    )


def test_voice_per_minute_and_daily_cap() -> None:
    now = [1000.0]
    limiter = InMemoryRateLimiter(clock=lambda: now[0])
    client = _configure(
        limiter=limiter,
        voice_sessions_per_minute=2,
        voice_sessions_per_day=3,
    )
    headers = {"Authorization": "Bearer key-alpha"}
    payload = {"fields": MINIMAL_FIELDS}

    assert (
        client.post("/voice/session", json=payload, headers=headers).status_code == 200
    )
    assert (
        client.post("/voice/session", json=payload, headers=headers).status_code == 200
    )
    assert (
        client.post("/voice/session", json=payload, headers=headers).status_code == 429
    )

    # Advance past 1 minute -> 3rd session succeeds, 4th hits daily cap.
    now[0] += 65.0
    assert (
        client.post("/voice/session", json=payload, headers=headers).status_code == 200
    )
    r_daily = client.post("/voice/session", json=payload, headers=headers)
    assert r_daily.status_code == 429
    assert "daily" in r_daily.json()["detail"].lower()


def test_request_body_size_limit_returns_413() -> None:
    client = _configure(max_request_body_bytes=256)
    oversized = {"fields": MINIMAL_FIELDS, "user_message": "x" * 500}
    resp = client.post(
        "/interview/turn",
        json=oversized,
        headers={"Authorization": "Bearer key-alpha"},
    )
    assert resp.status_code == 413


def test_schema_length_limits_return_422() -> None:
    client = _configure()
    headers = {"Authorization": "Bearer key-alpha"}

    long_label = [{**MINIMAL_FIELDS[0], "label": "a" * 301}]
    assert (
        client.post(
            "/voice/session", json={"fields": long_label}, headers=headers
        ).status_code
        == 422
    )

    too_many_options = [
        {
            **MINIMAL_FIELDS[0],
            "type": "select",
            "options": [{"value": f"v{i}", "label": f"L{i}"} for i in range(101)],
        }
    ]
    assert (
        client.post(
            "/voice/session", json={"fields": too_many_options}, headers=headers
        ).status_code
        == 422
    )

    long_option = [
        {
            **MINIMAL_FIELDS[0],
            "type": "select",
            "options": [{"value": "v", "label": "x" * 201}],
        }
    ]
    assert (
        client.post(
            "/voice/session", json={"fields": long_option}, headers=headers
        ).status_code
        == 422
    )


def test_production_disables_docs_and_refuses_unsafe_startup() -> None:
    with pytest.raises(RuntimeError, match="VOICE_SAMPLE_FORM"):
        create_app(
            Settings(
                _env_file=None,
                environment="production",
                divine_access_keys="prod-key",
                voice_sample_form=True,
            )
        )

    with pytest.raises(RuntimeError, match="DIVINE_ACCESS_KEYS"):
        create_app(
            Settings(
                _env_file=None,
                environment="production",
                divine_access_keys="",
                voice_sample_form=False,
            )
        )

    prod_app = create_app(
        Settings(
            _env_file=None,
            environment="production",
            divine_access_keys="prod-key",
            voice_sample_form=False,
        )
    )
    prod_client = TestClient(prod_app)
    assert prod_client.get("/health").status_code == 200
    assert prod_client.get("/docs").status_code == 404
    assert prod_client.get("/redoc").status_code == 404
    assert prod_client.get("/openapi.json").status_code == 404


def test_unhandled_exception_returns_generic_500_without_leaking_internals() -> None:
    class _BoomGroq:
        def __init__(self) -> None:
            self.chat = SimpleNamespace(
                completions=SimpleNamespace(create=self._create)
            )

        def _create(self, **kwargs: Any) -> Any:
            raise RuntimeError("SECRET_STACK_DETAIL_key-alpha")

    client = _configure(fake_groq=_BoomGroq())
    resp = client.post(
        "/interview/turn",
        json={"fields": MINIMAL_FIELDS, "user_message": "PRIVATE_DATA"},
        headers={"Authorization": "Bearer key-alpha"},
    )
    assert resp.status_code == 500
    assert resp.json() == {"detail": "Internal server error."}
    assert "SECRET_STACK_DETAIL" not in resp.text
    assert "key-alpha" not in resp.text


def test_voice_brain_enforces_max_duration_and_cancels_on_session_end() -> None:
    async def scenario() -> None:
        ended: list[str] = []
        session = SimpleNamespace(
            id="s-max",
            init={"fields": MINIMAL_FIELDS},
            end=lambda reason="": ended.append(reason),
        )
        brain = InterviewBrain(
            settings=Settings(_env_file=None, voice_max_call_seconds=0.05)
        )
        await brain.on_session_start(session)  # type: ignore[arg-type]
        await asyncio.sleep(0.12)
        assert ended == ["max_duration"]

        ended2: list[str] = []
        session2 = SimpleNamespace(
            id="s-clean",
            init={"fields": MINIMAL_FIELDS},
            end=lambda reason="": ended2.append(reason),
        )
        brain2 = InterviewBrain(
            settings=Settings(_env_file=None, voice_max_call_seconds=0.2)
        )
        await brain2.on_session_start(session2)  # type: ignore[arg-type]
        await brain2.on_session_end(session2)  # type: ignore[arg-type]
        await asyncio.sleep(0.25)
        assert ended2 == []

    asyncio.run(scenario())
