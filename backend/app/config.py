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


@lru_cache
def get_settings() -> Settings:
    return Settings()
