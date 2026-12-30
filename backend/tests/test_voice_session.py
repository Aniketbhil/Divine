import logging
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings, get_settings
from app.main import app, get_rate_limiter, get_voqalize_post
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
        "hasValue": False,
        "constraints": {"maxlength": 100},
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
        "hasValue": False,
        "constraints": {},
    },
]


@pytest.fixture(autouse=True)
def clear_overrides():
    yield
    app.dependency_overrides.clear()


def _make_client(http_post: Any, **setting_overrides: Any) -> TestClient:
    defaults: dict[str, Any] = {
        "_env_file": None,
        "divine_access_keys": "test-access-key",
        "voqalize_agent_secret": "sk_test_secret_value",
        "voqalize_agent_id": "agent_test_123",
        "voqalize_signal_url": "https://signal.voqalize.com/api/v1/sessions.connect",
        "voice_idle_timeout_ms": 120_000,
    }
    defaults.update(setting_overrides)
    app.dependency_overrides[get_settings] = lambda: Settings(**defaults)
    app.dependency_overrides[get_voqalize_post] = lambda: http_post
    app.dependency_overrides[get_rate_limiter] = InMemoryRateLimiter
    return TestClient(app, headers={"Authorization": "Bearer test-access-key"})


def test_voice_session_calls_connect_with_record_false_and_returns_response_unchanged(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    calls: list[dict[str, Any]] = []
    connect_response_body = {
        "webrtc_request_params": {
            "endpoint": "https://node.voqalize.test/webrtc",
            "headers": {"Authorization": "Bearer session-tok-123"},
        },
        "session_id": "sess_abc",
        "ice_config": {"iceServers": []},
    }

    def fake_post(url: str, **kwargs: Any) -> httpx.Response:
        calls.append({"url": url, **kwargs})
        return httpx.Response(200, json=connect_response_body)

    client = _make_client(fake_post)
    response = client.post("/voice/session", json={"fields": SAMPLE_FIELDS})

    assert response.status_code == 200
    assert response.json() == connect_response_body
    assert len(calls) == 1
    assert calls[0]["url"] == "https://signal.voqalize.com/api/v1/sessions.connect"
    assert calls[0]["headers"]["Authorization"] == "Bearer sk_test_secret_value"
    assert calls[0]["json"]["agent_id"] == "agent_test_123"
    assert calls[0]["json"]["config"] == {
        "record": False,
        "idle": {"timeout_ms": 120_000},
    }
    assert calls[0]["json"]["init"]["fields"][0]["id"] == "full-name"
    assert "sk_test_secret_value" not in response.text
    assert "sk_test_secret_value" not in caplog.text
    assert "session-tok-123" not in caplog.text


def test_voice_session_rejects_sensitive_and_invalid_fields_without_calling_voqalize() -> (
    None
):
    calls: list[str] = []

    def fake_post(url: str, **kwargs: Any) -> httpx.Response:
        calls.append(url)
        return httpx.Response(200, json={})

    client = _make_client(fake_post)

    # Sensitive field -> 400
    resp_sens = client.post(
        "/voice/session",
        json={
            "fields": [
                *SAMPLE_FIELDS,
                {
                    "id": "portal-password",
                    "name": "portal_password",
                    "label": "Password",
                    "type": "password",
                },
            ]
        },
    )
    assert resp_sens.status_code == 400

    # Empty fields -> 422
    resp_empty = client.post("/voice/session", json={"fields": []})
    assert resp_empty.status_code == 422

    # Extra value key -> 422
    resp_val = client.post(
        "/voice/session",
        json={"fields": [{**SAMPLE_FIELDS[0], "value": "SECRET"}]},
    )
    assert resp_val.status_code == 422

    assert calls == []


def test_voice_session_returns_503_when_credentials_missing() -> None:
    calls: list[str] = []

    def fake_post(url: str, **kwargs: Any) -> httpx.Response:
        calls.append(url)
        return httpx.Response(200, json={})

    client = _make_client(
        fake_post,
        voqalize_agent_secret="",
        voqalize_agent_id="",
    )
    response = client.post("/voice/session", json={"fields": SAMPLE_FIELDS})
    assert response.status_code == 503
    assert "VOQALIZE_AGENT_SECRET" in response.json()["detail"]
    assert "VOQALIZE_AGENT_ID" in response.json()["detail"]
    assert calls == []


def test_voice_session_handles_upstream_errors_and_redacts_secret(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    req = httpx.Request("POST", "https://signal.voqalize.com/api/v1/sessions.connect")

    def raise_timeout(url: str, **kwargs: Any) -> httpx.Response:
        raise httpx.TimeoutException("timed out", request=req)

    def raise_conn(url: str, **kwargs: Any) -> httpx.Response:
        raise httpx.ConnectError("offline", request=req)

    def return_409(url: str, **kwargs: Any) -> httpx.Response:
        return httpx.Response(
            409,
            json={
                "error": {"code": "agent_not_configured", "message": "No brain"},
                "info": "Agent has no brain sk_test_secret_value",
            },
        )

    def return_bad_json(url: str, **kwargs: Any) -> httpx.Response:
        return httpx.Response(200, text="not-json{{{")

    for handler, expected_status in [
        (raise_timeout, 504),
        (raise_conn, 502),
        (return_409, 409),
        (return_bad_json, 502),
    ]:
        client = _make_client(handler)
        response = client.post("/voice/session", json={"fields": SAMPLE_FIELDS})
        assert response.status_code == expected_status
        assert "sk_test_secret_value" not in response.text
        assert "sk_test_secret_value" not in caplog.text
