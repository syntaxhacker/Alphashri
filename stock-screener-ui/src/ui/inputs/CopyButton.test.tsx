// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { CopyButton } from "./CopyButton";

const writeText = vi.fn<(text: string) => Promise<void>>();
const originalClipboard = Object.getOwnPropertyDescriptor(globalThis.navigator, "clipboard");

beforeEach(() => {
  vi.useFakeTimers();
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  if (originalClipboard) Object.defineProperty(globalThis.navigator, "clipboard", originalClipboard);
  else Reflect.deleteProperty(globalThis.navigator, "clipboard");
});

function renderCopy(value: string, timeout = 1000) {
  render(() => (
    <CopyButton value={value} timeout={timeout}>
      {({ copied, copy }) => (
        <>
          <button type="button" data-testid="copy-trigger" onClick={copy}>
            {copied ? "Copied" : "Copy"}
          </button>
          <output data-testid="copy-state">{copied ? "yes" : "no"}</output>
        </>
      )}
    </CopyButton>
  ));
  // The render prop re-runs when `copied` flips, replacing its DOM subtree.
  return {
    trigger: () => screen.getByTestId("copy-trigger"),
    state: () => screen.getByTestId("copy-state"),
  };
}

describe("CopyButton", () => {
  test("writes the value on click, confirms, then clears the flag at the timeout", async () => {
    const { trigger, state } = renderCopy("NSE_EQ|INE002A01018", 200);
    expect(state()).toHaveTextContent(/^no$/);

    fireEvent.click(trigger());
    await vi.advanceTimersByTimeAsync(0);

    expect(writeText).toHaveBeenCalledWith("NSE_EQ|INE002A01018");
    expect(state()).toHaveTextContent(/^yes$/);

    await vi.advanceTimersByTimeAsync(199);
    expect(state()).toHaveTextContent(/^yes$/);
    await vi.advanceTimersByTimeAsync(1);
    expect(state()).toHaveTextContent(/^no$/);
  });

  test("an empty payload is written verbatim and still reports success", async () => {
    const { trigger, state } = renderCopy("");

    fireEvent.click(trigger());
    await vi.advanceTimersByTimeAsync(0);

    expect(writeText).toHaveBeenCalledWith("");
    expect(state()).toHaveTextContent(/^yes$/);
  });

  test("a rejected clipboard write keeps the confirmation off", async () => {
    writeText.mockRejectedValueOnce(new Error("permission denied"));
    const { trigger, state } = renderCopy("SECRET");

    fireEvent.click(trigger());
    await vi.advanceTimersByTimeAsync(0);

    expect(writeText).toHaveBeenCalledWith("SECRET");
    expect(state()).toHaveTextContent(/^no$/);
  });

  test("announces the copied state in a polite live region, then clears it", async () => {
    renderCopy("payload", 200);
    const status = document.querySelector('[data-part="copy-status"]') as HTMLElement;
    expect(status).toHaveAttribute("aria-live", "polite");
    expect(status.textContent).toBe("");

    fireEvent.click(screen.getByTestId("copy-trigger"));
    await vi.advanceTimersByTimeAsync(0);
    expect(status.textContent).toBe("Copied to clipboard");

    await vi.advanceTimersByTimeAsync(200);
    expect(status.textContent).toBe("");
  });

  // Solid ignores a returned function from an effect, so the confirmation
  // timer used to fire after the component was gone.
  test("unmount clears a pending confirmation timer", async () => {
    const clearSpy = vi.spyOn(globalThis, "clearTimeout");
    const { unmount } = render(() => (
      <CopyButton value="payload" timeout={5000}>
        {({ copy }) => (
          <button type="button" data-testid="copy-trigger" onClick={copy}>
            Copy
          </button>
        )}
      </CopyButton>
    ));
    fireEvent.click(screen.getByTestId("copy-trigger"));
    await vi.advanceTimersByTimeAsync(0);
    clearSpy.mockClear();

    unmount();

    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
  });
});
