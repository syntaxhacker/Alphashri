// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { SymbolChips } from "./SymbolChips";
import { searchSymbols } from "../../api/symbols";
import "@testing-library/jest-dom/vitest";

vi.mock("../../api/symbols", () => ({
  searchSymbols: vi.fn(),
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(searchSymbols).mockReset();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function Wrapper(props: { children: JSX.Element }) {
  return <UIProvider>{props.children}</UIProvider>;
}

function Harness(props: { onChange?: (symbols: string[]) => void }) {
  const [selected, setSelected] = createSignal<string[]>([]);
  return (
    <SymbolChips
      selectedSymbols={selected()}
      onSymbolsChange={(next) => {
        setSelected(next);
        props.onChange?.(next);
      }}
    />
  );
}

const tagLabels = () =>
  [...document.querySelectorAll<HTMLElement>('[data-part="multiselect-tag"]')].map(
    (tag) => tag.firstElementChild?.textContent ?? "",
  );

async function settle() {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("SymbolChips — remote multi-search", () => {
  it("selects two symbols sequentially, clearing and refocusing between searches", async () => {
    const onChange = vi.fn();
    vi.mocked(searchSymbols).mockImplementation(async (query) => {
      if (query === "TATA") return [{ symbol: "TATASTEEL", name: "Tata Steel Limited" }];
      if (query === "INFY") return [{ symbol: "INFY", name: "Infosys Limited" }];
      return [];
    });
    render(() => <Harness onChange={onChange} />, { wrapper: Wrapper });
    const input = within(screen.getByTestId("symbol-multiselect")).getByRole(
      "combobox",
    ) as HTMLInputElement;

    input.value = "TATA";
    fireEvent.input(input);
    expect(screen.getByText("Searching…")).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(300);
    await settle();

    expect(searchSymbols).toHaveBeenNthCalledWith(1, "TATA", 20);
    expect(screen.getByText("TATASTEEL - Tata Steel Limited")).toBeInTheDocument();
    fireEvent.click(screen.getByText("TATASTEEL - Tata Steel Limited"));
    await settle();

    expect(onChange).toHaveBeenNthCalledWith(1, ["TATASTEEL"]);
    expect(input.value).toBe("");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(document.activeElement).toBe(input);
    expect(tagLabels()).toEqual(["TATASTEEL"]);

    input.value = "INFY";
    fireEvent.input(input);
    expect(screen.getByText("Searching…")).toBeInTheDocument();
    await vi.advanceTimersByTimeAsync(300);
    await settle();

    expect(searchSymbols).toHaveBeenNthCalledWith(2, "INFY", 20);
    expect(screen.getByText("INFY - Infosys Limited")).toBeInTheDocument();
    fireEvent.click(screen.getByText("INFY - Infosys Limited"));
    await settle();

    expect(onChange).toHaveBeenNthCalledWith(2, ["TATASTEEL", "INFY"]);
    expect(input.value).toBe("");
    expect(input).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
    expect(tagLabels()).toEqual(["TATASTEEL", "INFY"]);
  });

  it("ignores a stale response from an earlier query", async () => {
    type SearchResults = Awaited<ReturnType<typeof searchSymbols>>;
    let resolveFirst!: (rows: SearchResults) => void;
    const first = new Promise<SearchResults>((resolve) => {
      resolveFirst = resolve;
    });
    vi.mocked(searchSymbols).mockImplementation((query) =>
      query === "TATA"
        ? first
        : Promise.resolve([{ symbol: "INFY", name: "Infosys Limited" }]),
    );
    render(() => <Harness />, { wrapper: Wrapper });
    const input = within(screen.getByTestId("symbol-multiselect")).getByRole(
      "combobox",
    ) as HTMLInputElement;

    input.value = "TATA";
    fireEvent.input(input);
    await vi.advanceTimersByTimeAsync(300);
    expect(searchSymbols).toHaveBeenCalledWith("TATA", 20);

    input.value = "INFY";
    fireEvent.input(input);
    await vi.advanceTimersByTimeAsync(300);
    await settle();
    expect(screen.getByText("INFY - Infosys Limited")).toBeInTheDocument();

    resolveFirst([{ symbol: "TATASTEEL", name: "Tata Steel Limited" }]);
    await settle();

    expect(screen.queryByText("TATASTEEL - Tata Steel Limited")).not.toBeInTheDocument();
    expect(screen.getByText("INFY - Infosys Limited")).toBeInTheDocument();
  });
});
