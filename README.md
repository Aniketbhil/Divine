# Divine

A Chrome extension that fills web forms through conversation.

## Structure

- `backend/` — FastAPI backend managed with `uv`
- `extension/` — Chrome extension (Manifest V3, React, TypeScript, Vite)
- `test-site/` — Local university admission test form
- `e2e/` — Playwright end-to-end tests

## Backend

### Run

```bash
cd backend
uv run uvicorn app.main:app --reload
```

The health endpoint is available at `http://127.0.0.1:8000/health` and returns `{"status": "ok"}`.

### Test

```bash
cd backend
uv run pytest
```

### Lint

```bash
cd backend
uv run ruff check .
```

### Format

```bash
cd backend
uv run ruff format --check .
```

### Voqalize Voice Brain

Set `GROQ_API_KEY`, `VOQALIZE_AGENT_SECRET`, and `VOQALIZE_CORTEX_URL` in `backend/.env` (see `backend/.env.example`). Optionally set `VOICE_SAMPLE_FORM=true` for Playground testing without `session.init` data (off by default). Then run:

```bash
cd backend
uv run python -m app.voice.interview_brain
```

See [docs/voice-protocol.md](docs/voice-protocol.md) for the `session.init`, `fields_updated`, and `set_field_value` message formats.

### Docker

Build and run the backend container (single uvicorn worker, non-root user, reads `PORT` with default `8000`):

```bash
cd backend
docker build -t divine-backend .
docker run --rm -p 8000:8000 --env-file .env -e RUN_VOICE_BRAIN=false divine-backend
```

Set `RUN_VOICE_BRAIN=true` to run the Voqalize voice brain inside FastAPI's lifespan instead of as a separate process. If the brain fails, `/health` reports `{"status": "degraded", "voice_brain": "failed"}` without exposing error details.

## Extension

### Install

```bash
cd extension
npm install
```

### Build

```bash
cd extension
npm run build
```

This outputs the loadable extension to `extension/dist`.

To load it in Chrome:
1. Open `chrome://extensions`.
2. Enable **Developer mode**.
3. Click **Load unpacked** and select `extension/dist`.
4. Open the extension's **Options** page and paste your Divine backend access key (stored in `chrome.storage.local`).

### Security & Limits

- `POST /interview/turn` and `POST /voice/session` require `Authorization: Bearer <key>` matching a comma-separated key in `DIVINE_ACCESS_KEYS` (checked in constant time; all requests are rejected when unset). `GET /health` stays public.
- Rate limits (`TEXT_TURNS_PER_MINUTE`, `VOICE_SESSIONS_PER_MINUTE`, `VOICE_SESSIONS_PER_DAY`) use an **in-memory single-instance** limiter. Multi-worker or multi-instance deployments need a shared store such as Redis.
- Request bodies are capped at `MAX_REQUEST_BODY_BYTES` (`413` when exceeded), and schema fields/options/labels/history enforce Pydantic length limits.
- Voice call duration: Voqalize enforces a hard 1-hour `max_duration` platform cap and does not expose a custom `max_duration` in `sessions.connect`. Divine sets `config.idle.timeout_ms` (`VOICE_IDLE_TIMEOUT_MS`) in `sessions.connect` and enforces `VOICE_MAX_CALL_SECONDS` in the voice brain (`session.end("max_duration")`) and client timer. A live call cannot be terminated externally via HTTP; closing the brain or client socket ends it, with Voqalize's 1-hour cap as the outer bound.
- Setting `ENVIRONMENT=production` disables `/docs`, `/redoc`, and `/openapi.json`, and refuses to start if `VOICE_SAMPLE_FORM=true` or `DIVINE_ACCESS_KEYS` is empty.

### Typecheck, Lint, and Test

```bash
cd extension
npm run typecheck
npm run lint
npm run test
```

## Test Site

Serve the local university admission form with Python:

```bash
python3 -m http.server 8080 --directory test-site
```

Open `http://127.0.0.1:8080` in your browser.

## End-to-End Tests

Build the extension in E2E mode (which adds tab-targeting support absent from the normal build), install Playwright Chromium once, and run the tests:

```bash
cd extension && npm run build:e2e
cd ../e2e && npm ci && npx playwright install chromium
npm test
```

Playwright automatically starts `test-site/` on `127.0.0.1:8080` and the fake-Groq backend (`backend/tests/e2e_app.py`) on `127.0.0.1:8000` with no API key required.

## CI

All workflows run on pushes to `main` and on all pull requests with read-only `contents: read` permissions:

- [`.github/workflows/backend-ci.yml`](.github/workflows/backend-ci.yml) — installs `uv`, runs `uv sync --locked`, `uv run ruff check .`, `uv run ruff format --check .`, and `uv run pytest` inside `backend/`.
- [`.github/workflows/extension-ci.yml`](.github/workflows/extension-ci.yml) — sets up Node from `extension/.nvmrc` with npm caching on `extension/package-lock.json`, runs `npm ci`, `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` inside `extension/`, and uploads `extension/dist` as the `divine-extension` artifact (failing if empty).
- [`.github/workflows/e2e.yml`](.github/workflows/e2e.yml) — sets up Python (`uv`) and Node, builds the extension with `npm run build:e2e`, installs Playwright Chromium with system dependencies, runs `e2e/` tests, and uploads the Playwright report on failure.
