import "@testing-library/jest-dom/vitest";
import { vi } from "vitest";

vi.mock("@voqalize/client-transport", () => ({
  VoqalizeMediaManager: class VoqalizeMediaManager {
    onCallHealthChanged() {
      return () => {};
    }
  },
  createVoqalizeTransport: () => ({}),
}));
