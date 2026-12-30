import asyncio
import json
import logging
import time
from types import SimpleNamespace
from typing import Any

import groq
import httpx
import pytest
from voqalize.conformance import (
    DirectConnection,
    VoqalizeDriver,
    brain_server,
    generate_keypair,
    mint_voqalize_token,
)

from app.config import Settings
from app.voice import interview_brain
from app.voice.interview_brain import GREETING_TEXT, RETRY_MESSAGE, InterviewBrain

INITIAL_FIELDS = [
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

UNLOCKED_FIELDS = [
    {**INITIAL_FIELDS[0], "hasValue": True},
    {**INITIAL_FIELDS[1], "hasValue": True},
    {
        "id": "city",
        "name": "city",
        "label": "City",
        "type": "select",
        "required": True,
        "options": [
            {"value": "Pune", "label": "Pune"},
            {"value": "Mumbai", "label": "Mumbai"},
        ],
        "disabled": False,
        "hasValue": False,
        "constraints": {},
    },
]


class FakeGroqClient:
    def __init__(
        self,
        replies: list[dict[str, Any]] | None = None,
        error: Exception | None = None,
        delay_seconds: float = 0.0,
    ) -> None:
        self.replies = list(replies or [])
        self.error = error
        self.delay_seconds = delay_seconds
        self.calls: list[dict[str, Any]] = []
        self.chat = SimpleNamespace(completions=SimpleNamespace(create=self._create))

    def _create(self, **kwargs: Any) -> Any:
        self.calls.append(kwargs)
        if self.delay_seconds > 0:
            time.sleep(self.delay_seconds)
        if self.error is not None:
            raise self.error
        reply = self.replies.pop(0)
        return SimpleNamespace(
            choices=[
                SimpleNamespace(message=SimpleNamespace(content=json.dumps(reply)))
            ]
        )


def _make_settings(**overrides: Any) -> Settings:
    defaults: dict[str, Any] = {
        "_env_file": None,
        "groq_api_key": "fake-groq-key",
        "groq_model": "openai/gpt-oss-120b",
        "min_answer_confidence": 0.7,
        "voqalize_agent_secret": "sk_fake_voqalize",
        "voqalize_cortex_url": "wss://cortex.example.test",
        "voice_sample_form": False,
    }
    defaults.update(overrides)
    return Settings(**defaults)


def test_voice_brain_init_fields_updated_and_dispatch_actions(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.DEBUG)

    async def scenario() -> None:
        fake = FakeGroqClient(
            replies=[
                {
                    "answers": [
                        {
                            "field_id": "full-name",
                            "value": "PRIVATE_NAME_VALUE",
                            "confidence": 0.99,
                        },
                        {
                            "field_id": "state",
                            "value": "Maharashtra",
                            "confidence": 0.98,
                        },
                        {
                            "field_id": "unknown",
                            "value": "bad",
                            "confidence": 0.99,
                        },
                    ],
                    "assistant_message": "Got PRIVATE_NAME_VALUE from Maharashtra. Pick your city on screen.",
                },
                {
                    "answers": [
                        {"field_id": "city", "value": "Pune", "confidence": 0.99},
                    ],
                    "assistant_message": "Pune is saved. Please review and submit.",
                },
            ]
        )
        settings = _make_settings()
        keypair = generate_keypair()

        async with brain_server(
            lambda: InterviewBrain(settings=settings, groq_client=fake),
            public_keys=keypair.public_pem,
        ) as server:
            token = mint_voqalize_token(
                private_key_pem=keypair.private_pem,
                session_id="s-flow",
                agent_id="agent_test",
            )
            driver = VoqalizeDriver(
                DirectConnection(server.url, "s-flow", token=token),
                session_id="s-flow",
                default_timeout=10.0,
            )
            await driver.open()
            try:
                greet_turn = await driver.start_session(init={"fields": INITIAL_FIELDS})
                assert greet_turn is not None
                assert greet_turn.text == GREETING_TEXT
                assert fake.calls == []

                turn1 = await driver.user_says(
                    "My name is PRIVATE_NAME_VALUE and I live in Maharashtra."
                )
                assert turn1.completed
                assert "Maharashtra" in turn1.text

                cmds = await driver.collect_ui_commands(min_count=2)
                assert cmds[:2] == [
                    {
                        "command": "set_field_value",
                        "payload": {
                            "field_id": "full-name",
                            "value": "PRIVATE_NAME_VALUE",
                        },
                    },
                    {
                        "command": "set_field_value",
                        "payload": {"field_id": "state", "value": "Maharashtra"},
                    },
                ]

                await driver.send_ui_event(
                    "fields_updated", {"fields": UNLOCKED_FIELDS}
                )
                await asyncio.sleep(0.1)

                turn2 = await driver.user_says("Pune")
                assert turn2.completed
                assert "Pune" in turn2.text

                cmds2 = await driver.collect_ui_commands(min_count=3)
                assert cmds2[2] == {
                    "command": "set_field_value",
                    "payload": {"field_id": "city", "value": "Pune"},
                }

                # Voice prompt addendum reached Groq.
                system_prompt = fake.calls[0]["messages"][0]["content"]
                assert "read it back briefly" in system_prompt
                assert "long option lists" in system_prompt

                # Verify transcripts and answer values were never logged.
                assert "PRIVATE_NAME_VALUE" not in caplog.text
                assert "fake-groq-key" not in caplog.text
                assert "sk_fake_voqalize" not in caplog.text
            finally:
                await driver.aclose()

    asyncio.run(scenario())


def test_voice_brain_groq_error_speaks_retry_and_dispatches_nothing() -> None:
    async def scenario() -> None:
        req = httpx.Request("POST", "https://api.groq.com/openai/v1/chat/completions")
        fake = FakeGroqClient(error=groq.APITimeoutError(request=req))
        settings = _make_settings()
        keypair = generate_keypair()

        async with brain_server(
            lambda: InterviewBrain(settings=settings, groq_client=fake),
            public_keys=keypair.public_pem,
        ) as server:
            token = mint_voqalize_token(
                private_key_pem=keypair.private_pem,
                session_id="s-err",
                agent_id="agent_test",
            )
            driver = VoqalizeDriver(
                DirectConnection(server.url, "s-err", token=token),
                session_id="s-err",
                default_timeout=10.0,
            )
            await driver.open()
            try:
                await driver.start_session(init={"fields": INITIAL_FIELDS})
                turn = await driver.user_says("My name is Aarav.")
                assert turn.completed
                assert turn.text == RETRY_MESSAGE
                assert "please try again" in turn.text.lower()
                assert driver.ui_commands == []
            finally:
                await driver.aclose()

    asyncio.run(scenario())


def test_voice_brain_cancelled_turn_leaves_no_half_applied_answers() -> None:
    async def scenario() -> None:
        fake = FakeGroqClient(
            replies=[
                {
                    "answers": [
                        {
                            "field_id": "full-name",
                            "value": "Aarav",
                            "confidence": 0.99,
                        }
                    ],
                    "assistant_message": "Got Aarav.",
                }
            ],
            delay_seconds=0.3,
        )
        brain = InterviewBrain(settings=_make_settings(), groq_client=fake)
        dispatched: list[object] = []
        session = SimpleNamespace(
            id="s-cancel",
            init={"fields": INITIAL_FIELDS},
            dispatch=dispatched.append,
        )
        await brain.on_session_start(session)  # type: ignore[arg-type]

        async def consume_turn() -> None:
            async for _ in brain.on_user_message(
                session,  # type: ignore[arg-type]
                SimpleNamespace(text="My name is Aarav."),  # type: ignore[arg-type]
            ):
                pass

        task = asyncio.create_task(consume_turn())
        await asyncio.sleep(0.05)
        task.cancel()
        with pytest.raises(asyncio.CancelledError):
            await task

        assert brain.answers == {}
        assert dispatched == []

    asyncio.run(scenario())


def test_voice_brain_refuses_sensitive_fields_in_init_without_calling_groq() -> None:
    async def scenario() -> None:
        fake = FakeGroqClient(
            replies=[{"answers": [], "assistant_message": "Never called."}]
        )
        settings = _make_settings()
        keypair = generate_keypair()

        bad_fields = [
            *INITIAL_FIELDS,
            {
                "id": "portal-password",
                "name": "portal_password",
                "label": "Portal password",
                "type": "password",
                "required": False,
                "options": [],
                "disabled": False,
                "hasValue": False,
                "constraints": {},
            },
        ]

        async with brain_server(
            lambda: InterviewBrain(settings=settings, groq_client=fake),
            public_keys=keypair.public_pem,
        ) as server:
            token = mint_voqalize_token(
                private_key_pem=keypair.private_pem,
                session_id="s-sens",
                agent_id="agent_test",
            )
            driver = VoqalizeDriver(
                DirectConnection(server.url, "s-sens", token=token),
                session_id="s-sens",
                default_timeout=10.0,
            )
            await driver.open()
            try:
                await driver.start_session(init={"fields": bad_fields})
                turn = await driver.user_says("Hello")
                assert turn.completed
                assert "sensitive" in turn.text.lower()
                assert fake.calls == []
                assert driver.ui_commands == []
            finally:
                await driver.aclose()

    asyncio.run(scenario())


def test_voice_sample_form_flag_controls_empty_init_behavior() -> None:
    async def scenario() -> None:
        session = SimpleNamespace(id="s-sample", init={})

        brain_off = InterviewBrain(settings=_make_settings(voice_sample_form=False))
        await brain_off.on_session_start(session)  # type: ignore[arg-type]
        assert brain_off.fields == []

        brain_on = InterviewBrain(settings=_make_settings(voice_sample_form=True))
        await brain_on.on_session_start(session)  # type: ignore[arg-type]
        assert len(brain_on.fields) > 0
        assert all(f.type != "password" for f in brain_on.fields)

    asyncio.run(scenario())


def test_voice_brain_main_exits_clearly_when_settings_missing(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    called = False

    async def fake_serve(*args: object, **kwargs: object) -> None:
        nonlocal called
        called = True

    monkeypatch.setattr(interview_brain, "serve", fake_serve)

    with pytest.raises(SystemExit) as exc_info:
        asyncio.run(
            interview_brain.main(
                _make_settings(
                    voqalize_agent_secret="",
                    voqalize_cortex_url="",
                    groq_api_key="",
                )
            )
        )

    assert exc_info.value.code == 1
    assert called is False
    stderr = capsys.readouterr().err
    assert "VOQALIZE_AGENT_SECRET" in stderr
    assert "VOQALIZE_CORTEX_URL" in stderr
    assert "GROQ_API_KEY" in stderr
