// @vitest-environment happy-dom
import { render, screen } from "@solidjs/testing-library";
import { describe, expect, it } from "vitest";
import { Center } from "./Center";

describe("Center", () => {
  it("spreads unknown attributes onto the host element", () => {
    render(() => <Center data-testid="center" role="region" aria-label="Loading area" />);

    const center = screen.getByTestId("center");
    expect(center).toHaveAttribute("role", "region");
    expect(center).toHaveAttribute("aria-label", "Loading area");
    expect(center).not.toHaveAttribute("className");
  });
});
