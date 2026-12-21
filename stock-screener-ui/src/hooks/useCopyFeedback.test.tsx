// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@solidjs/testing-library";
import { useCopyFeedback, type CopyFeedback } from "./useCopyFeedback";

let api: CopyFeedback | null = null;

function Harness() {
  api = useCopyFeedback();
  return <div data-testid="copy-msg">{api.copyMsg() ?? ""}</div>;
}

const writeText = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  writeText.mockReset();
  writeText.mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  api = null;
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("useCopyFeedback", () => {
  test("copying no rows writes nothing and never claims success", async () => {
    render(() => <Harness />);
    await api!.copyRows([], [{ key: "symbol", header: "Symbol" }]);
    expect(writeText).not.toHaveBeenCalled();
    expect(api!.copyMsg()).toBe("Nothing to copy");
    expect(api!.copyFailed()).toBe(true);
  });

  test("copying no symbols writes nothing and never claims success", async () => {
    render(() => <Harness />);
    await api!.copySymbols([]);
    expect(writeText).not.toHaveBeenCalled();
    expect(api!.copyMsg()).toBe("Nothing to copy");
    expect(api!.copyFailed()).toBe(true);
  });

  test("the symbols toast counts the deduped symbols actually written", async () => {
    render(() => <Harness />);
    await api!.copySymbols([{ symbol: "RELIANCE" }, { symbol: "RELIANCE.NS" }, { symbol: "TCS" }]);
    expect(writeText).toHaveBeenCalledWith("NSE:RELIANCE,NSE:TCS");
    await waitFor(() => expect(api!.copyMsg()).toBe("Copied 2 symbols"));
    expect(api!.copyFailed()).toBe(false);
  });

  test("the rows toast counts the rows written", async () => {
    render(() => <Harness />);
    await api!.copyRows([{ symbol: "RELIANCE" }, { symbol: "TCS" }], [{ key: "symbol" }]);
    expect(writeText).toHaveBeenCalledWith("symbol\nRELIANCE\nTCS");
    await waitFor(() => expect(api!.copyMsg()).toBe("Copied 2 rows"));
  });

  test("the toast renders in the harness surface", async () => {
    render(() => <Harness />);
    await api!.copySymbols([{ symbol: "TCS" }]);
    await waitFor(() => expect(screen.getByTestId("copy-msg")).toHaveTextContent("Copied 1 symbol"));
  });
});

describe("useCopyFeedback disposal", () => {
  test("a clipboard promise resolving after unmount installs no timer or toast", async () => {
    let resolveWrite!: () => void;
    writeText.mockReturnValue(
      new Promise<void>((resolve) => {
        resolveWrite = resolve;
      }),
    );
    const view = render(() => <Harness />);
    const copy = api!.copySymbols([{ symbol: "TCS" }]);
    view.unmount();
    resolveWrite();
    await copy;
    // Disposed: no post-unmount state flip and no orphan timeout.
    expect(api!.copyMsg()).toBeNull();
  });
});
