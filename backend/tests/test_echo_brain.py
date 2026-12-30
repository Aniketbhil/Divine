import asyncio
import logging
from types import SimpleNamespace

import pytest
from voqalize.sdk import SpeechChunk, SpeechEnd, SpeechStart

from app.config import Settings
from app.voice import echo_brain


def test_echo_brain_greets_and_echoes_user_words(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)
    brain = echo_brain.EchoBrain()

    async def run() -> tuple[str, list[object]]:
        greeting = await brain.greet(session=None)
        events = [
            event
            async for event in brain.on_user_message(
                session=None,
                msg=SimpleNamespace(text="PRIVATE_SPOKEN_WORDS"),
            )
        ]
        return greeting, events

    greeting, events = asyncio.run(run())

    assert greeting == echo_brain.GREETING_TEXT
    assert len(events) == 3
    assert isinstance(events[0], SpeechStart)
    assert isinstance(events[1], SpeechChunk)
    assert events[1].text == "You said: PRIVATE_SPOKEN_WORDS"
    assert isinstance(events[2], SpeechEnd)
    assert "PRIVATE_SPOKEN_WORDS" not in caplog.text


@pytest.mark.parametrize(
    ("secret", "cortex_url", "expected_missing"),
    [
        ("", "", ["VOQALIZE_AGENT_SECRET", "VOQALIZE_CORTEX_URL"]),
        ("", "wss://cortex.example.test", ["VOQALIZE_AGENT_SECRET"]),
        ("sk_fake_test_secret", "", ["VOQALIZE_CORTEX_URL"]),
        ("   ", "wss://cortex.example.test", ["VOQALIZE_AGENT_SECRET"]),
    ],
)
def test_echo_brain_exits_clearly_when_settings_missing(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    secret: str,
    cortex_url: str,
    expected_missing: list[str],
) -> None:
    called = False

    async def fake_serve(**kwargs: object) -> None:
        nonlocal called
        called = True

    monkeypatch.setattr(echo_brain, "serve", fake_serve)

    settings = Settings(
        _env_file=None,
        voqalize_agent_secret=secret,
        voqalize_cortex_url=cortex_url,
    )

    with pytest.raises(SystemExit) as exc_info:
        asyncio.run(echo_brain.main(settings))

    assert exc_info.value.code == 1
    assert called is False
    stderr = capsys.readouterr().err
    for name in expected_missing:
        assert name in stderr
    assert "sk_fake_test_secret" not in stderr


def test_echo_brain_calls_serve_with_configured_credentials(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    captured: dict[str, object] = {}

    async def fake_serve(*args: object, **kwargs: object) -> None:
        captured["args"] = args
        captured["kwargs"] = kwargs

    monkeypatch.setattr(echo_brain, "serve", fake_serve)

    settings = Settings(
        _env_file=None,
        voqalize_agent_secret="sk_fake_test_secret",
        voqalize_cortex_url="wss://cortex.example.test",
    )

    asyncio.run(echo_brain.main(settings))

    assert captured["args"] == (echo_brain.EchoBrain,)
    assert captured["kwargs"] == {
        "version": "0.1.0",
        "cortex_url": "wss://cortex.example.test",
        "api_key": "sk_fake_test_secret",
    }
