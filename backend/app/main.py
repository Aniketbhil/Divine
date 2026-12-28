from fastapi import FastAPI

app = FastAPI(title="Divine Backend")


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
