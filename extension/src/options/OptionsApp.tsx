import { useEffect, useState, type FormEvent } from "react";
import {
  clearAccessKey,
  getAccessKey,
  setAccessKey,
} from "../shared/accessKey";

export default function OptionsApp() {
  const [keyInput, setKeyInput] = useState("");
  const [hasSavedKey, setHasSavedKey] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void getAccessKey().then((saved) => {
      if (!cancelled) {
        setHasSavedKey(saved.length > 0);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async (event: FormEvent) => {
    event.preventDefault();
    setStatusMessage(null);
    setErrorMessage(null);

    const trimmed = keyInput.trim();
    if (!trimmed) {
      setErrorMessage("Please enter an access key before saving.");
      return;
    }

    try {
      await setAccessKey(trimmed);
      setKeyInput("");
      setHasSavedKey(true);
      setStatusMessage("Access key saved locally.");
    } catch {
      setErrorMessage("Could not save the access key.");
    }
  };

  const handleClear = async () => {
    setStatusMessage(null);
    setErrorMessage(null);
    try {
      await clearAccessKey();
      setKeyInput("");
      setHasSavedKey(false);
      setStatusMessage("Access key cleared.");
    } catch {
      setErrorMessage("Could not clear the access key.");
    }
  };

  return (
    <main className="opts-container">
      <section className="opts-card">
        <h1 className="opts-title">Divine Options</h1>
        <p className="opts-copy">
          Paste your Divine backend access key below. It is stored only in{" "}
          <code>chrome.storage.local</code> on this device and sent as a Bearer
          token to the backend.
        </p>

        <p className="opts-status-line">
          Current status:{" "}
          <strong>{hasSavedKey ? "Key saved" : "No key saved"}</strong>
        </p>

        <form className="opts-form" onSubmit={handleSave}>
          <label className="opts-label" htmlFor="access-key-input">
            Access key
          </label>
          <input
            id="access-key-input"
            type="password"
            className="opts-input"
            autoComplete="off"
            placeholder="Paste access key"
            value={keyInput}
            onChange={(e) => setKeyInput(e.target.value)}
          />
          <div className="opts-actions">
            <button type="submit" className="opts-btn-primary">
              Save key
            </button>
            <button
              type="button"
              className="opts-btn-secondary"
              onClick={handleClear}
              disabled={!hasSavedKey}
            >
              Clear key
            </button>
          </div>
        </form>

        {statusMessage && (
          <div className="opts-success" role="status">
            {statusMessage}
          </div>
        )}
        {errorMessage && (
          <div className="opts-error" role="alert">
            {errorMessage}
          </div>
        )}
      </section>
    </main>
  );
}
