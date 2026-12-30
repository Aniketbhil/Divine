import { useState } from "react";
import {
  getMicrophoneErrorMessage,
  requestAndReleaseMicrophone,
} from "../shared/microphone";

type PermissionFlowState = "idle" | "requesting" | "granted" | "error";

export default function MicPermissionApp() {
  const [status, setStatus] = useState<PermissionFlowState>("idle");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleAllow = async () => {
    setStatus("requesting");
    setErrorMessage(null);

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      setStatus("error");
      setErrorMessage(
        "Microphone access is not supported in this browser environment.",
      );
      return;
    }

    try {
      await requestAndReleaseMicrophone();
      setStatus("granted");
    } catch (err) {
      setStatus("error");
      setErrorMessage(getMicrophoneErrorMessage(err).message);
    }
  };

  return (
    <main className="perm-container">
      <section className="perm-card">
        <h1 className="perm-title">Allow microphone for Divine</h1>
        <p className="perm-copy">
          Chrome may block microphone prompts inside the side panel. Granting
          permission here lets you use the <strong>Voice</strong> button in the
          Divine side panel.
        </p>
        <p className="perm-copy perm-muted">
          The microphone is only turned on when you click Voice. Right now it is
          used solely for a local input-level test — no audio is recorded,
          stored, or sent anywhere.
        </p>

        {status === "granted" ? (
          <div className="perm-success" role="status">
            Microphone access granted! All tracks were released immediately. You
            can close this tab and return to the Divine side panel.
          </div>
        ) : (
          <button
            type="button"
            className="perm-btn"
            onClick={handleAllow}
            disabled={status === "requesting"}
          >
            {status === "requesting" ? "Requesting..." : "Allow microphone"}
          </button>
        )}

        {errorMessage && (
          <div className="perm-error" role="alert">
            {errorMessage}
          </div>
        )}
      </section>
    </main>
  );
}
