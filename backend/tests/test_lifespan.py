import asyncio
import logging

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app


def _settings(**overrides: object) -> Settings:
    defaults: dict[str, object] = {
        "_env_file": None,
        "environment": "development",
        "divine_access_keys": "test-key",
        "groq_api_key": "fake-groq",
        "voqalize_agent_secret": "sk_fake",
        "voqalize_cortex_url": "wss://cortex.example.test",
        "run_voice_brain": False,
    }
    defaults.update(overrides)
    return Settings(**defaults)  # type: ignore[arg-type]


def test_lifespan_does_not_start_voice_brain_when_disabled() -> None:
    started = False

    async def fake_runner(_settings: Settings) -> None:
        nonlocal started
        started = True

    app = create_app(_settings(run_voice_brain=False), voice_brain_runner=fake_runner)
    with TestClient(app) as client:
        resp = client.get("/health")
        assert resp.status_code == 200
        assert resp.json() == {"status": "ok"}

    assert started is False


def test_lifespan_starts_and_cancels_voice_brain_when_enabled() -> None:
    started = False
    cancelled = False

    async def fake_runner(_settings: Settings) -> None:
        nonlocal started, cancelled
        started = True
        try:
            await asyncio.sleep(60)
        except asyncio.CancelledError:
            cancelled = True
            raise

    app = create_app(_settings(run_voice_brain=True), voice_brain_runner=fake_runner)
    with TestClient(app) as client:
        resp = client.get("/health")
        assert resp.status_code == 200
        assert resp.json() == {"status": "ok", "voice_brain": "running"}

    assert started is True
    assert cancelled is True


def test_lifespan_reports_voice_brain_failure_in_health_without_exposing_details(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)

    async def failing_runner(_settings: Settings) -> None:
        raise RuntimeError("SECRET_BRAIN_FAILURE_DETAIL")

    app = create_app(_settings(run_voice_brain=True), voice_brain_runner=failing_runner)
    with TestClient(app) as client:
        resp = client.get("/health")
        assert resp.status_code == 200
        assert resp.json() == {"status": "degraded", "voice_brain": "failed"}
        assert "SECRET_BRAIN_FAILURE_DETAIL" not in resp.text

    assert "SECRET_BRAIN_FAILURE_DETAIL" not in caplog.text
    assert "RuntimeError" in caplog.text
