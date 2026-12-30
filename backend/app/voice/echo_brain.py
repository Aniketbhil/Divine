import asyncio
import sys
from collections.abc import AsyncIterator
from typing import Any

from voqalize.sdk import Brain, SpeechChunk, SpeechEnd, SpeechStart, serve

from app.config import Settings, get_settings

GREETING_TEXT = "Hi, I'm Divine's echo brain. Say something and I'll repeat it."


class EchoBrain(Brain):
    async def greet(self, session: Any) -> str:
        return GREETING_TEXT

    async def on_user_message(
        self, session: Any, msg: Any
    ) -> AsyncIterator[SpeechStart | SpeechChunk | SpeechEnd]:
        yield SpeechStart()
        yield SpeechChunk(f"You said: {msg.text}")
        yield SpeechEnd()


def get_missing_voqalize_settings(settings: Settings) -> list[str]:
    missing: list[str] = []
    if not settings.voqalize_agent_secret.strip():
        missing.append("VOQALIZE_AGENT_SECRET")
    if not settings.voqalize_cortex_url.strip():
        missing.append("VOQALIZE_CORTEX_URL")
    return missing


async def main(settings: Settings | None = None) -> None:
    resolved = settings if settings is not None else get_settings()
    missing = get_missing_voqalize_settings(resolved)
    if missing:
        names = ", ".join(missing)
        print(
            f"Missing required Voqalize setting(s): {names}. "
            "Set them in backend/.env or your environment and try again.",
            file=sys.stderr,
        )
        raise SystemExit(1)

    await serve(
        EchoBrain,
        version="0.1.0",
        cortex_url=resolved.voqalize_cortex_url.strip(),
        api_key=resolved.voqalize_agent_secret.strip(),
    )


if __name__ == "__main__":
    asyncio.run(main())
