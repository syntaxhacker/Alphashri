// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import {
  PATTERNS_LOAD_ERROR_COPY,
  PatternsErrorCopy,
  UPSTOX_CONNECT_HINT,
} from "./PatternsErrorCopy";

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

  test("logs a given detail once across multiple surfaces, but logs distinct details", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    render(() => (
      <>
        <PatternsErrorCopy detail="dedupe fixture: same upstream outage" data-testid="err-a" />
        <PatternsErrorCopy detail="dedupe fixture: same upstream outage" data-testid="err-b" />
      </>
    ));
    expect(err).toHaveBeenCalledTimes(1);
    expect(err).toHaveBeenCalledWith("[patterns]", "dedupe fixture: same upstream outage");

    cleanup();
    render(() => <PatternsErrorCopy detail="dedupe fixture: second distinct outage" data-testid="err-c" />);
    expect(err).toHaveBeenCalledTimes(2);
  });

  test("shows the actionable Upstox hint without rendering the raw 503 detail", () => {
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const detail = "503 upstox_credential_missing: Upstox isn't connected, so live data can't load.";
    render(() => <PatternsErrorCopy detail={detail} data-testid="err" />);
    const alert = screen.getByTestId("err");
    expect(alert).toHaveTextContent(PATTERNS_LOAD_ERROR_COPY);
    expect(alert).toHaveTextContent(UPSTOX_CONNECT_HINT);
    expect(alert).not.toHaveTextContent("upstox_credential_missing");
    expect(alert).not.toHaveTextContent("live data can't load");
    expect(err).toHaveBeenCalledWith("[patterns]", detail);
  });
});
