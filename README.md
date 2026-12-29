# Divine

A Chrome extension that fills web forms through conversation.

## Structure

- `backend/` — FastAPI backend managed with `uv`
- `extension/` — Chrome extension (placeholder)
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

## Test Site

Serve the local university admission form with Python:

```bash
python3 -m http.server 8080 --directory test-site
```

Open `http://127.0.0.1:8080` in your browser.

## CI

GitHub Actions runs [`.github/workflows/backend-ci.yml`](.github/workflows/backend-ci.yml) on pushes to `main` and on all pull requests. It installs `uv`, syncs dependencies with `uv sync --locked`, checks lint and formatting with `ruff`, and runs `pytest` inside `backend/` with read-only `contents: read` permissions.
