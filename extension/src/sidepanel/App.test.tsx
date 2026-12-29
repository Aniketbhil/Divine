import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import App from "./App";

describe("Side panel", () => {
  it("renders the Divine title", () => {
    render(<App />);
    expect(
      screen.getByRole("heading", { level: 1, name: "Divine" }),
    ).toBeInTheDocument();
  });
});
