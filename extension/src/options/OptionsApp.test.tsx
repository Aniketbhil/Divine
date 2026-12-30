import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import OptionsApp from "./OptionsApp";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("OptionsApp", () => {
  it("saves and clears the access key in chrome.storage.local with a masked input", async () => {
    const store = new Map<string, unknown>();
    vi.stubGlobal("chrome", {
      storage: {
        local: {
          get: vi.fn(async (key: string) => ({ [key]: store.get(key) })),
          set: vi.fn(async (obj: Record<string, unknown>) => {
            for (const [k, v] of Object.entries(obj)) store.set(k, v);
          }),
          remove: vi.fn(async (key: string) => {
            store.delete(key);
          }),
        },
      },
    });

    render(<OptionsApp />);
    expect(await screen.findByText("No key saved")).toBeInTheDocument();

    const input = screen.getByLabelText("Access key");
    expect(input).toHaveAttribute("type", "password");

    fireEvent.change(input, { target: { value: "my-secret-access-key" } });
    fireEvent.click(screen.getByRole("button", { name: "Save key" }));

    expect(
      await screen.findByText("Access key saved locally."),
    ).toBeInTheDocument();
    expect(store.get("divine_access_key")).toBe("my-secret-access-key");
    expect(screen.getByText("Key saved")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Clear key" }));
    await waitFor(() => {
      expect(store.has("divine_access_key")).toBe(false);
    });
    expect(screen.getByText("Access key cleared.")).toBeInTheDocument();
  });
});
