# Divine

A Chrome extension that fills web forms through conversation.

## Structure

- `backend/` — FastAPI backend managed with `uv`
- `extension/` — Chrome extension (placeholder)
- `test-site/` — Local test forms (placeholder)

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
