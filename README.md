# Divine

A Chrome extension that fills web forms through conversation.

## Structure

- `backend/` — FastAPI backend managed with `uv`
- `extension/` — Chrome extension (Manifest V3, React, TypeScript, Vite)
- `test-site/` — Local university admission test form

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

## CI

Both workflows run on pushes to `main` and on all pull requests with read-only `contents: read` permissions:

- [`.github/workflows/backend-ci.yml`](.github/workflows/backend-ci.yml) — installs `uv`, runs `uv sync --locked`, `uv run ruff check .`, `uv run ruff format --check .`, and `uv run pytest` inside `backend/`.
- [`.github/workflows/extension-ci.yml`](.github/workflows/extension-ci.yml) — sets up Node from `extension/.nvmrc` with npm caching on `extension/package-lock.json`, runs `npm ci`, `npm run typecheck`, `npm run lint`, `npm test`, and `npm run build` inside `extension/`, and uploads `extension/dist` as the `divine-extension` artifact (failing if empty).
