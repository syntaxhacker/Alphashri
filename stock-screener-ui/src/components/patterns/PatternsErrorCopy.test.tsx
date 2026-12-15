// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { PATTERNS_LOAD_ERROR_COPY, PatternsErrorCopy } from "./PatternsErrorCopy";

describe("PatternsErrorCopy", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  test("renders the fixed copy and logs the raw detail to the console only", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    render(() => (
      <PatternsErrorCopy detail="evidence fixture: feed exploded" data-testid="err" />
    ));
    const alert = screen.getByTestId("err");
    expect(alert).toHaveTextContent(PATTERNS_LOAD_ERROR_COPY);
    expect(alert).not.toHaveTextContent("exploded");
    expect(err).toHaveBeenCalledWith("[patterns]", "evidence fixture: feed exploded");
  });

  test("prepends the scope label to the fixed copy when given", () => {
    render(() => <PatternsErrorCopy label="5m" detail="boom" data-testid="err" />);
    expect(screen.getByTestId("err")).toHaveTextContent(`5m — ${PATTERNS_LOAD_ERROR_COPY}`);
  });

  test("renders the fixed copy without a log when there is no detail", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    render(() => <PatternsErrorCopy data-testid="err" />);
    expect(screen.getByTestId("err")).toHaveTextContent(PATTERNS_LOAD_ERROR_COPY);
    expect(err).not.toHaveBeenCalled();
  });
});
