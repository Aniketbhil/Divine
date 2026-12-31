from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

BACKEND_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BACKEND_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    environment: str = "development"
    divine_access_keys: str = ""

    groq_api_key: str = ""
    groq_model: str = "openai/gpt-oss-120b"
    groq_timeout_seconds: float = 30.0
    min_answer_confidence: float = 0.7

    voqalize_agent_secret: str = ""
    voqalize_agent_id: str = ""
    voqalize_cortex_url: str = ""
    voqalize_signal_url: str = "https://signal.voqalize.com/api/v1/sessions.connect"
    voqalize_timeout_seconds: float = 15.0
    voice_sample_form: bool = False
    run_voice_brain: bool = False
    voice_idle_timeout_ms: int = 120_000
    voice_max_call_seconds: float = 600.0

    text_turns_per_minute: int = 30
    voice_sessions_per_minute: int = 5
    voice_sessions_per_day: int = 20
    max_request_body_bytes: int = 65_536

    @property
    def is_production(self) -> bool:
        return self.environment.strip().lower() == "production"

    def parsed_access_keys(self) -> list[str]:
        return [
            key.strip() for key in self.divine_access_keys.split(",") if key.strip()
        ]


def validate_production_settings(settings: Settings) -> None:
    if not settings.is_production:
        return
    if settings.voice_sample_form:
        raise RuntimeError(
            "Refusing to start in production with VOICE_SAMPLE_FORM enabled."
        )
    if not settings.parsed_access_keys():
        raise RuntimeError(
            "Refusing to start in production without DIVINE_ACCESS_KEYS configured."
        )


@lru_cache
def get_settings() -> Settings:
    return Settings()
