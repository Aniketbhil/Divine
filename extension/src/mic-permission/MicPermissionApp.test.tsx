import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import MicPermissionApp from "./MicPermissionApp";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("MicPermissionApp", () => {
  it("explains why the mic is needed and stops all tracks immediately after permission is granted", async () => {
    const stop = vi.fn();
    const getUserMedia = vi.fn().mockResolvedValue({
      getTracks: () => [{ stop }],
    });
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

    render(<MicPermissionApp />);
    expect(
      screen.getByText(/no audio is recorded, stored, or sent anywhere/i),
    ).toBeInTheDocument();
    expect(getUserMedia).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Allow microphone" }));

    expect(
      await screen.findByText(/microphone access granted/i),
    ).toBeInTheDocument();
    expect(getUserMedia).toHaveBeenCalledWith({ audio: true });
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it("shows re-enable instructions when permission is denied", async () => {
    const getUserMedia = vi
      .fn()
      .mockRejectedValue(new DOMException("Blocked", "NotAllowedError"));
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

    render(<MicPermissionApp />);
    fireEvent.click(screen.getByRole("button", { name: "Allow microphone" }));

    expect(
      await screen.findByText(/chrome:\/\/settings\/content\/microphone/i),
    ).toBeInTheDocument();
  });

  it("shows clear messages for no microphone and mic in use", async () => {
    const getUserMedia = vi
      .fn()
      .mockRejectedValueOnce(new DOMException("None", "NotFoundError"))
      .mockRejectedValueOnce(new DOMException("Busy", "NotReadableError"));
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });

    render(<MicPermissionApp />);
    fireEvent.click(screen.getByRole("button", { name: "Allow microphone" }));
    expect(await screen.findByText(/no microphone found/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Allow microphone" }));
    expect(await screen.findByText(/already in use/i)).toBeInTheDocument();
  });
});
