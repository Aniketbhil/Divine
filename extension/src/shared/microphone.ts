export type MicPermissionState = "granted" | "denied" | "prompt" | "unknown";

export type MicErrorKind = "denied" | "not-found" | "in-use" | "unsupported" | "other";

export interface MicErrorInfo {
  kind: MicErrorKind;
  message: string;
}

export const MIC_DENIED_MESSAGE =
  "Microphone access is blocked. To re-enable it, click the lock or site settings icon in Chrome's address bar, set Microphone to Allow (or visit chrome://settings/content/microphone), then try again.";

export async function queryMicrophonePermission(): Promise<MicPermissionState> {
  if (
    typeof navigator === "undefined" ||
    !navigator.permissions ||
    typeof navigator.permissions.query !== "function"
  ) {
    return "unknown";
  }

  try {
    const status = await navigator.permissions.query({
      name: "microphone" as PermissionName,
    });
    if (
      status.state === "granted" ||
      status.state === "denied" ||
      status.state === "prompt"
    ) {
      return status.state;
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}

export function getMicrophoneErrorMessage(error: unknown): MicErrorInfo {
  const name =
    error instanceof DOMException || error instanceof Error ? error.name : "";

  if (name === "NotAllowedError" || name === "PermissionDeniedError") {
    return { kind: "denied", message: MIC_DENIED_MESSAGE };
  }

  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return {
      kind: "not-found",
      message: "No microphone found. Connect a microphone and try again.",
    };
  }

  if (name === "NotReadableError" || name === "TrackStartError") {
    return {
      kind: "in-use",
      message:
        "Microphone is already in use by another app or tab. Close it and try again.",
    };
  }

  return {
    kind: "other",
    message: "Could not access the microphone. Please check your device settings and try again.",
  };
}

export function stopMediaStream(
  stream: MediaStream | null | undefined,
): void {
  if (!stream) return;
  for (const track of stream.getTracks()) {
    track.stop();
  }
}

export async function requestAndReleaseMicrophone(): Promise<void> {
  if (
    typeof navigator === "undefined" ||
    !navigator.mediaDevices ||
    typeof navigator.mediaDevices.getUserMedia !== "function"
  ) {
    throw new Error("Microphone API is not available in this browser.");
  }

  const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  stopMediaStream(stream);
}

export function openMicPermissionPage(): void {
  if (
    typeof chrome === "undefined" ||
    !chrome.tabs?.create ||
    !chrome.runtime?.getURL
  ) {
    return;
  }
  void chrome.tabs.create({ url: chrome.runtime.getURL("mic-permission.html") });
}
