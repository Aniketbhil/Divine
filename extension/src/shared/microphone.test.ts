import { afterEach, describe, expect, it, vi } from "vitest";
import {
  MIC_DENIED_MESSAGE,
  getMicrophoneErrorMessage,
  queryMicrophonePermission,
  requestAndReleaseMicrophone,
  stopMediaStream,
} from "./microphone";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("microphone helpers", () => {
  it("queries microphone permission state and falls back to unknown on errors", async () => {
    vi.stubGlobal("navigator", {
      permissions: {
        query: vi.fn().mockResolvedValueOnce({ state: "granted" }),
      },
    });
    expect(await queryMicrophonePermission()).toBe("granted");

    vi.stubGlobal("navigator", {
      permissions: {
        query: vi.fn().mockRejectedValueOnce(new Error("unsupported")),
      },
    });
    expect(await queryMicrophonePermission()).toBe("unknown");
  });

  it("maps denied, missing, and in-use errors to clear messages", () => {
    expect(
      getMicrophoneErrorMessage(new DOMException("Denied", "NotAllowedError")),
    ).toEqual({ kind: "denied", message: MIC_DENIED_MESSAGE });

    expect(
      getMicrophoneErrorMessage(new DOMException("Missing", "NotFoundError"))
        .message,
    ).toMatch(/no microphone found/i);

    expect(
      getMicrophoneErrorMessage(new DOMException("Busy", "NotReadableError"))
        .message,
    ).toMatch(/already in use/i);
  });

  it("stops every track in a media stream", () => {
    const stopA = vi.fn();
    const stopB = vi.fn();
    const stream = {
      getTracks: () => [{ stop: stopA }, { stop: stopB }],
    } as unknown as MediaStream;

    stopMediaStream(stream);
    expect(stopA).toHaveBeenCalledTimes(1);
    expect(stopB).toHaveBeenCalledTimes(1);
  });

  it("requests microphone access and immediately stops all tracks", async () => {
    const stop = vi.fn();
    const getUserMedia = vi.fn().mockResolvedValue({
      getTracks: () => [{ stop }],
    });
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

    await requestAndReleaseMicrophone();
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(stop).toHaveBeenCalledTimes(1);
  });
});
