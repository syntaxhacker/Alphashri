// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi, beforeEach } from "vitest";
import { render, screen, waitFor, fireEvent } from "@solidjs/testing-library";
import { createSignal } from "solid-js";

const searchSymbols = vi.fn();
vi.mock("@/api/symbols", () => ({
  searchSymbols: (...args: unknown[]) => searchSymbols(...args),
}));

import SymbolAutocomplete, { placeMenuBox, type BoxRect } from "./SymbolAutocomplete";

const optionTexts = () =>
  screen.queryAllByRole("option").map((o) => o.textContent ?? "");

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const settle = (promise: Promise<unknown>) => promise.catch(() => undefined);

beforeEach(() => {
  searchSymbols.mockReset();
  searchSymbols.mockResolvedValue([{ symbol: "RELIANCE", name: "Reliance Industries" }]);
});

describe("SymbolAutocomplete", () => {
  test("debounces the query and commits the selected symbol", async () => {
        const onChange = vi.fn();
    render(() => (<SymbolAutocomplete value="NETWEB" onChange={onChange} />));

    const input = screen.getByLabelText("Symbol");
    await fireEvent.input(input, { target: { value: "" } });
    await fireEvent.input(input, { target: { value: "RELI" } });

    await waitFor(() => expect(searchSymbols).toHaveBeenCalledWith("RELI", 10));

    const option = await screen.findByText("RELIANCE");
    await fireEvent.click(option);

    expect(onChange).toHaveBeenCalledWith("RELIANCE");
  });

  test("keeps typed text after async options resolve", async () => {
        render(() => (<SymbolAutocomplete value="" onChange={vi.fn()} />));
    const input = screen.getByLabelText("Symbol");

    await fireEvent.input(screen.getByLabelText("Symbol"), { target: { value: "RELI" } });
    await waitFor(() => expect(searchSymbols).toHaveBeenCalledWith("RELI", 10));
    await screen.findByText("RELIANCE");

    // Regression: the previous reset on options load used to wipe the uncontrolled input.
    expect(input).toHaveValue("RELI");
  });

  test("shows extra options when the input is empty", async () => {
        render(() => (<SymbolAutocomplete
        value=""
        onChange={vi.fn()}
        extraOptions={["NIFTY", "BANKNIFTY", "nifty"]}
      />),
    );

    await fireEvent.focus(screen.getByLabelText("Symbol"));

    await waitFor(() => {
      const texts = optionTexts();
      expect(texts.some((t) => t.includes("NIFTY"))).toBe(true);
      expect(texts.some((t) => t.includes("BANKNIFTY"))).toBe(true);
    });
    // Case-insensitive dedupe keeps a single NIFTY row.
    expect(optionTexts().filter((t) => t.startsWith("NIFTY"))).toHaveLength(1);
  });

  test("filters extras by substring and appends API results", async () => {
        searchSymbols.mockResolvedValue([{ symbol: "TATASTEEL", name: "Tata Steel Limited" }]);
    render(() => (<SymbolAutocomplete
        value=""
        onChange={vi.fn()}
        extraOptions={["NIFTY", "TATA"]}
      />),
    );

    await fireEvent.input(screen.getByLabelText("Symbol"), { target: { value: "TATA" } });
    await waitFor(() => expect(searchSymbols).toHaveBeenCalledWith("TATA", 10));
    await screen.findByText("TATASTEEL");

    const texts = optionTexts();
    expect(texts).toHaveLength(2);
    expect(texts[0]).toContain("TATA");
    expect(texts[1]).toContain("TATASTEEL");
  });

  test("dedupes an API result that is already an extra option", async () => {
        searchSymbols.mockResolvedValue([{ symbol: "RELIANCE", name: "Reliance Industries" }]);
    render(() => (<SymbolAutocomplete
        value=""
        onChange={vi.fn()}
        extraOptions={["RELIANCE"]}
      />),
    );

    await fireEvent.input(screen.getByLabelText("Symbol"), { target: { value: "RELI" } });
    await waitFor(() => expect(searchSymbols).toHaveBeenCalledWith("RELI", 10));
    await screen.findByText("RELIANCE");

    expect(optionTexts().filter((t) => t.includes("RELIANCE"))).toHaveLength(1);
  });

  test("compact mode drops the floating label and uses a placeholder", () => {
    render(() => (<SymbolAutocomplete
        value="NIFTY"
        onChange={vi.fn()}
        extraOptions={["NIFTY"]}
        compact
        testid="compact-symbol"
      />),
    );

    expect(screen.queryByLabelText("Symbol")).not.toBeInTheDocument();
    expect(screen.getByPlaceholderText("Index or F&O stock")).toHaveValue("NIFTY");
    expect(screen.getByTestId("compact-symbol")).toBeInTheDocument();
  });

  test("defaults to the xs field height for existing consumers", () => {
    render(() => (<SymbolAutocomplete value="" onChange={vi.fn()} compact testid="default-size" />),
    );
    // TextInput xs box is 24px; the default must stay byte-identical.
    expect((screen.getByTestId("default-size") as HTMLElement).style.height).toBe("24px");
  });

  test('size="sm" renders the 30px field and composes with compact', () => {
    render(() => (<SymbolAutocomplete value="" onChange={vi.fn()} compact size="sm" testid="sm-size" />),
    );
    const input = screen.getByTestId("sm-size") as HTMLElement;
    expect(input.style.height).toBe("30px");
    // compact still drops the label/placeholder contract at the larger size.
    expect(screen.getByPlaceholderText("Index or F&O stock")).toBe(input);
    expect(screen.queryByLabelText("Symbol")).not.toBeInTheDocument();
  });

  test("selects a static extra option", async () => {
        const onChange = vi.fn();
    render(() => (<SymbolAutocomplete
        value=""
        onChange={onChange}
        extraOptions={["NIFTY", "BANKNIFTY"]}
        compact
      />),
    );

    await fireEvent.focus(screen.getByPlaceholderText("Index or F&O stock"));
    await fireEvent.click(await screen.findByText("BANKNIFTY"));

    expect(onChange).toHaveBeenCalledWith("BANKNIFTY");
  });
});

const listbox = () => document.querySelector<HTMLElement>('[data-part="symbol-autocomplete-list"]');

describe("SymbolAutocomplete — async request identity", () => {
  test("a delayed SENSEX response cannot replace current RELIANCE results", async () => {
    const sensex = deferred<Array<{ symbol: string; name: string }>>();
    const reliance = deferred<Array<{ symbol: string; name: string }>>();
    searchSymbols.mockImplementation((query: string) =>
      query === "SENSEX" ? sensex.promise : reliance.promise,
    );
    render(() => <SymbolAutocomplete value="" onChange={vi.fn()} />);
    const input = screen.getByLabelText("Symbol");

    await fireEvent.input(input, { target: { value: "SENSEX" } });
    await waitFor(() => expect(searchSymbols).toHaveBeenCalledWith("SENSEX", 10));
    await fireEvent.input(input, { target: { value: "RELIANCE" } });
    await waitFor(() => expect(searchSymbols).toHaveBeenCalledWith("RELIANCE", 10));

    reliance.resolve([{ symbol: "RELIANCE", name: "Reliance Industries" }]);
    await settle(reliance.promise);
    await screen.findByRole("option", { name: /RELIANCE/ });

    sensex.resolve([
      { symbol: "SENSEXADD", name: "Sensex Add" },
      { symbol: "SENSEXETF", name: "Sensex ETF" },
    ]);
    await settle(sensex.promise);

    expect(input).toHaveValue("RELIANCE");
    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option")).toHaveTextContent("RELIANCE");
    expect(optionTexts().join(" ")).not.toContain("SENSEX");
  });

  test("a late response cannot reopen the list after pointer selection", async () => {
    const pending = deferred<Array<{ symbol: string; name: string }>>();
    searchSymbols.mockReturnValue(pending.promise);
    const onChange = vi.fn();
    render(() => (
      <SymbolAutocomplete value="" onChange={onChange} extraOptions={["RELIANCE"]} />
    ));
    const input = screen.getByLabelText("Symbol");

    await fireEvent.input(input, { target: { value: "RELI" } });
    await waitFor(() => expect(searchSymbols).toHaveBeenCalledWith("RELI", 10));
    await fireEvent.click(screen.getByRole("option", { name: "RELIANCE" }));
    expect(onChange).toHaveBeenCalledWith("RELIANCE");
    expect(listbox()).toBeNull();

    pending.resolve([{ symbol: "RELIANCE", name: "Reliance Industries" }]);
    await settle(pending.promise);

    expect(listbox()).toBeNull();
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
  });

  test("a late response cannot reopen the list after Escape", async () => {
    const pending = deferred<Array<{ symbol: string; name: string }>>();
    searchSymbols.mockReturnValue(pending.promise);
    render(() => (
      <SymbolAutocomplete value="" onChange={vi.fn()} extraOptions={["RELIANCE"]} />
    ));
    const input = screen.getByLabelText("Symbol");

    await fireEvent.input(input, { target: { value: "RELI" } });
    await waitFor(() => expect(searchSymbols).toHaveBeenCalledWith("RELI", 10));
    await screen.findByRole("option", { name: "RELIANCE" });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(listbox()).toBeNull();

    pending.resolve([{ symbol: "RELIANCE", name: "Reliance Industries" }]);
    await settle(pending.promise);

    expect(listbox()).toBeNull();
    expect(input).toHaveAttribute("aria-expanded", "false");
  });

  test("a late response cannot reopen the list after Enter commits typed text", async () => {
    const pending = deferred<Array<{ symbol: string; name: string }>>();
    searchSymbols.mockReturnValue(pending.promise);
    const onChange = vi.fn();
    render(() => <SymbolAutocomplete value="" onChange={onChange} />);
    const input = screen.getByLabelText("Symbol");

    await fireEvent.input(input, { target: { value: "RELI" } });
    await waitFor(() => expect(searchSymbols).toHaveBeenCalledWith("RELI", 10));
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("RELI");
    expect(listbox()).toBeNull();

    pending.resolve([{ symbol: "RELIANCE", name: "Reliance Industries" }]);
    await settle(pending.promise);

    expect(listbox()).toBeNull();
    expect(input).toHaveAttribute("aria-expanded", "false");
  });

  test("an external value reset invalidates an older pending response", async () => {
    const pending = deferred<Array<{ symbol: string; name: string }>>();
    searchSymbols.mockReturnValue(pending.promise);
    const [value, setValue] = createSignal("");
    render(() => <SymbolAutocomplete value={value()} onChange={vi.fn()} />);
    const input = screen.getByLabelText("Symbol");

    await fireEvent.input(input, { target: { value: "RELI" } });
    await waitFor(() => expect(searchSymbols).toHaveBeenCalledWith("RELI", 10));
    setValue("RELIANCE");
    await waitFor(() => expect(input).toHaveValue("RELIANCE"));

    pending.resolve([{ symbol: "RELIANCE", name: "Reliance Industries" }]);
    await settle(pending.promise);

    expect(listbox()).toBeNull();
    expect(input).toHaveAttribute("aria-expanded", "false");
  });

  test("filters unrelated async results against the current trimmed query and preserves dedupe", async () => {
    const pending = deferred<Array<{ symbol: string; name: string }>>();
    searchSymbols.mockReturnValue(pending.promise);
    render(() => (
      <SymbolAutocomplete
        value=""
        onChange={vi.fn()}
        extraOptions={["SENSEX", "RELIANCE"]}
      />
    ));

    await fireEvent.input(screen.getByLabelText("Symbol"), { target: { value: "  reli  " } });
    await waitFor(() => expect(searchSymbols).toHaveBeenCalledWith("reli", 10));
    pending.resolve([
      { symbol: "SENSEXADD", name: "Sensex Add" },
      { symbol: "RELIANCE", name: "Reliance Industries" },
      { symbol: "RELIANCE", name: "Reliance Industries duplicate" },
    ]);
    await settle(pending.promise);

    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option")).toHaveTextContent("RELIANCE");
    expect(optionTexts().join(" ")).not.toContain("SENSEX");
  });

  test("a stale error completion preserves current-query results", async () => {
    const sensex = deferred<Array<{ symbol: string; name: string }>>();
    const reliance = deferred<Array<{ symbol: string; name: string }>>();
    searchSymbols.mockImplementation((query: string) =>
      query === "SENSEX" ? sensex.promise : reliance.promise,
    );
    render(() => <SymbolAutocomplete value="" onChange={vi.fn()} />);
    const input = screen.getByLabelText("Symbol");

    await fireEvent.input(input, { target: { value: "SENSEX" } });
    await waitFor(() => expect(searchSymbols).toHaveBeenCalledWith("SENSEX", 10));
    await fireEvent.input(input, { target: { value: "RELIANCE" } });
    await waitFor(() => expect(searchSymbols).toHaveBeenCalledWith("RELIANCE", 10));
    reliance.resolve([{ symbol: "RELIANCE", name: "Reliance Industries" }]);
    await settle(reliance.promise);
    await screen.findByRole("option", { name: /RELIANCE/ });

    sensex.reject(new Error("late Sensex failure"));
    await settle(sensex.promise);

    expect(screen.getAllByRole("option")).toHaveLength(1);
    expect(screen.getByRole("option")).toHaveTextContent("RELIANCE");
    expect(input).toHaveAttribute("aria-expanded", "true");
  });
});

/**
 * Both consumers render the field inside an `overflow:hidden` band (the
 * simulator header, the replay cards). An `absolute` child of the field is cut
 * off at that edge — the same defect that forced Select/MultiSelect to portal.
 */
describe("SymbolAutocomplete — portalled list", () => {
  test("renders the list outside the field subtree and positions it fixed", async () => {
    const { container } = render(() => (
      <div style={{ overflow: "hidden" }}>
        <SymbolAutocomplete value="" onChange={vi.fn()} extraOptions={["NIFTY"]} />
      </div>
    ));

    await fireEvent.focus(screen.getByLabelText("Symbol"));
    await screen.findByText("NIFTY");

    const list = listbox()!;
    expect(container.contains(list)).toBe(false);
    expect(list.style.position).toBe("fixed");
  });

  test("a mousedown inside the list does not dismiss it, and the option still commits", async () => {
    const onChange = vi.fn();
    render(() => (<SymbolAutocomplete value="" onChange={onChange} extraOptions={["NIFTY", "BANKNIFTY"]} />));

    await fireEvent.focus(screen.getByLabelText("Symbol"));
    const option = await screen.findByText("BANKNIFTY");

    fireEvent.mouseDown(option);
    expect(listbox()).not.toBeNull();

    // A real pointer presses before it clicks; the value must survive the
    // mousedown that (correctly) does not dismiss the list.
    fireEvent.click(option);
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("BANKNIFTY");
    expect(listbox()).toBeNull();
  });

  test("an outside mousedown closes the list", async () => {
    render(() => (<SymbolAutocomplete value="" onChange={vi.fn()} extraOptions={["NIFTY"]} />));

    await fireEvent.focus(screen.getByLabelText("Symbol"));
    await screen.findByText("NIFTY");
    expect(listbox()).not.toBeNull();

    fireEvent.mouseDown(document.body);
    expect(listbox()).toBeNull();
  });

  test("keyboard: Escape closes, Enter commits the typed text (unchanged behaviour)", async () => {
    const onChange = vi.fn();
    render(() => (<SymbolAutocomplete value="" onChange={onChange} extraOptions={["NIFTY", "BANKNIFTY"]} />));

    const input = screen.getByLabelText("Symbol");
    fireEvent.focus(input);
    await screen.findByText("NIFTY");

    fireEvent.keyDown(input, { key: "Escape" });
    expect(listbox()).toBeNull();

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("");
  });

  test("Enter commits a mouse-highlighted option", async () => {
    const onChange = vi.fn();
    render(() => (<SymbolAutocomplete value="" onChange={onChange} extraOptions={["NIFTY", "BANKNIFTY"]} />));

    const input = screen.getByLabelText("Symbol");
    fireEvent.focus(input);
    const row = await screen.findByRole("option", { name: /BANKNIFTY/ });

    fireEvent.mouseEnter(row);
    expect(row).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(input, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith("BANKNIFTY");
    expect(listbox()).toBeNull();
  });

  test("a list orphaned by a detached field is cleared before another opens", async () => {
    // A never-disposed tree would leave its portalled list in <body> answering
    // queries for the next field's options.
    const first = render(() => (<SymbolAutocomplete value="" onChange={vi.fn()} extraOptions={["NIFTY"]} />));
    await fireEvent.focus(screen.getByLabelText("Symbol"));
    await screen.findByText("NIFTY");
    first.container.remove();
    expect(listbox()).not.toBeNull();

    render(() => (<SymbolAutocomplete value="" onChange={vi.fn()} extraOptions={["NIFTY"]} />));
    await fireEvent.focus(screen.getByLabelText("Symbol"));
    await screen.findByText("NIFTY");
    expect(document.querySelectorAll('[data-part="symbol-autocomplete-list"]').length).toBe(1);
  });

  test("withinPortal={false} keeps the inline absolute list", async () => {
    const { container } = render(() => (
      <SymbolAutocomplete value="" onChange={vi.fn()} extraOptions={["NIFTY"]} withinPortal={false} />
    ));

    await fireEvent.focus(screen.getByLabelText("Symbol"));
    await screen.findByText("NIFTY");

    const list = listbox()!;
    expect(container.contains(list)).toBe(true);
    expect(list.style.position).toBe("absolute");
  });
});

/**
 * Combobox keyboard + ARIA wiring, mirroring the Select pattern
 * (`src/ui/inputs/Select.tsx`): role/expanded/controls/activedescendant on the
 * input, clamped ArrowUp/Down, Home/End, Enter on the active option.
 */
describe("SymbolAutocomplete — combobox keyboard", () => {
  test("wires combobox ARIA to the listbox and its options", async () => {
    render(() => (<SymbolAutocomplete value="" onChange={vi.fn()} extraOptions={["NIFTY", "BANKNIFTY"]} testid="combo-aria" />));

    const combo = screen.getByRole("combobox", { name: "Symbol" });
    expect(combo).toHaveAttribute("aria-expanded", "false");
    expect(combo).toHaveAttribute("aria-haspopup", "listbox");
    expect(combo).toHaveAttribute("aria-autocomplete", "list");
    // No listbox is mounted while closed, so aria-controls must be absent —
    // naming it is a dangling IDREF (axe aria-valid-attr-value).
    expect(combo).not.toHaveAttribute("aria-controls");
    expect(combo).not.toHaveAttribute("aria-activedescendant");

    await fireEvent.focus(combo);
    await screen.findByText("NIFTY");

    expect(combo).toHaveAttribute("aria-expanded", "true");
    const list = listbox()!;
    expect(combo).toHaveAttribute("aria-controls", list.id);
    expect(list.id).toBeTruthy();
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(2);
    for (const option of options) {
      expect(option.id).toBe(optionIdFor(list, option));
      expect(option).toHaveAttribute("aria-selected", "false");
    }
    expect(combo).not.toHaveAttribute("aria-activedescendant");
  });

  test("compact mode names the combobox from the visible placeholder text", () => {
    render(() => (<SymbolAutocomplete value="" onChange={vi.fn()} compact testid="combo-compact" />));

    const combo = screen.getByRole("combobox", { name: /Index or F&O stock/ });
    expect(combo).toHaveAttribute("aria-label", expect.stringContaining("Index or F&O stock"));
    expect(screen.getByPlaceholderText("Index or F&O stock")).toBe(combo);
    // The hidden label must not resurrect as the exact accessible name.
    expect(screen.queryByLabelText("Symbol")).not.toBeInTheDocument();
  });

  test("ArrowDown/ArrowUp move aria-activedescendant and clamp at both ends; Home/End jump", async () => {
    render(() => (<SymbolAutocomplete value="" onChange={vi.fn()} extraOptions={["NIFTY", "BANKNIFTY"]} />));

    const combo = screen.getByRole("combobox");
    await fireEvent.focus(combo);
    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(2);
    const [first, second] = options;

    fireEvent.keyDown(combo, { key: "ArrowDown" });
    expect(combo).toHaveAttribute("aria-activedescendant", first.id);
    expect(first).toHaveAttribute("aria-selected", "true");
    expect(second).toHaveAttribute("aria-selected", "false");

    fireEvent.keyDown(combo, { key: "ArrowDown" });
    expect(combo).toHaveAttribute("aria-activedescendant", second.id);
    expect(second).toHaveAttribute("aria-selected", "true");
    expect(first).toHaveAttribute("aria-selected", "false");

    // Clamp, per Select: no wrap past the last option.
    fireEvent.keyDown(combo, { key: "ArrowDown" });
    expect(combo).toHaveAttribute("aria-activedescendant", second.id);

    fireEvent.keyDown(combo, { key: "ArrowUp" });
    expect(combo).toHaveAttribute("aria-activedescendant", first.id);

    fireEvent.keyDown(combo, { key: "ArrowUp" });
    expect(combo).toHaveAttribute("aria-activedescendant", first.id);

    fireEvent.keyDown(combo, { key: "End" });
    expect(combo).toHaveAttribute("aria-activedescendant", second.id);

    fireEvent.keyDown(combo, { key: "Home" });
    expect(combo).toHaveAttribute("aria-activedescendant", first.id);
  });

  test("ArrowDown reopens a list closed with Escape (Select pattern)", async () => {
    render(() => (<SymbolAutocomplete value="" onChange={vi.fn()} extraOptions={["NIFTY"]} />));

    const combo = screen.getByRole("combobox");
    await fireEvent.focus(combo);
    await screen.findByText("NIFTY");

    fireEvent.keyDown(combo, { key: "Escape" });
    expect(listbox()).toBeNull();
    expect(combo).toHaveAttribute("aria-expanded", "false");

    fireEvent.keyDown(combo, { key: "ArrowDown" });
    expect(combo).toHaveAttribute("aria-expanded", "true");
    await screen.findByText("NIFTY");
    expect(listbox()).not.toBeNull();
  });

  test("Enter picks the second option after two ArrowDowns", async () => {
    const onChange = vi.fn();
    render(() => (<SymbolAutocomplete value="" onChange={onChange} extraOptions={["NIFTY", "BANKNIFTY"]} />));

    const combo = screen.getByRole("combobox");
    await fireEvent.focus(combo);
    await screen.findByText("NIFTY");

    fireEvent.keyDown(combo, { key: "ArrowDown" });
    fireEvent.keyDown(combo, { key: "ArrowDown" });
    fireEvent.keyDown(combo, { key: "Enter" });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("BANKNIFTY");
    expect(listbox()).toBeNull();
    expect(combo).toHaveAttribute("aria-expanded", "false");
  });

  test("Enter with the list open and no highlight falls back to the first option", async () => {
    const onChange = vi.fn();
    render(() => (<SymbolAutocomplete value="" onChange={onChange} extraOptions={["NIFTY", "BANKNIFTY"]} />));

    const combo = screen.getByRole("combobox");
    await fireEvent.focus(combo);
    await screen.findByText("NIFTY");

    fireEvent.keyDown(combo, { key: "Enter" });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith("NIFTY");
  });
});

// Option ids follow the listbox id (`<listboxId>-option-<index>`, Select pattern).
function optionIdFor(list: HTMLElement, option: HTMLElement) {
  return `${list.id}-option-${screen.getAllByRole("option").indexOf(option)}`;
}

/**
 * Geometry cannot be measured in happy-dom (every rect is zero), so the
 * placement maths is asserted directly. A real browser is still needed for the
 * rendered rects — see the report.
 */
describe("placeMenuBox", () => {
  const viewport = { width: 1200, height: 800 };
  const fieldAt = (top: number, bottom: number, left = 200, width = 220): BoxRect => ({ top, bottom, left, width });

  test("opens below the field at the field's width when there is room", () => {
    const p = placeMenuBox(fieldAt(100, 124), 0, viewport, 220);
    expect(p.top).toBe(128);
    expect(p.left).toBe(200);
    expect(p.width).toBe(220);
    expect(p.maxHeight).toBe(240);
  });

  test("flips above when the field sits near the bottom edge", () => {
    const p = placeMenuBox(fieldAt(740, 764), 240, viewport, 220);
    expect(p.top).toBe(496);
    // Never above the 8px gutter even with a flipped 240px list.
    expect(p.top).toBeGreaterThanOrEqual(8);
    expect(p.top + 240).toBeLessThanOrEqual(764);
  });

  test("clamps to the right gutter instead of overflowing the viewport", () => {
    const p = placeMenuBox(fieldAt(100, 124, 1150, 220), 0, viewport, 220);
    expect(p.left).toBe(1200 - 220 - 8);
    expect(p.left + p.width!).toBeLessThanOrEqual(1200 - 8);
  });

  test("shrinks the list height when neither side fits the full 240px", () => {
    // A short viewport: 168px below and 92px above. The list must stay below and
    // shrink, never render at 240px and hang off the bottom edge.
    const p = placeMenuBox(fieldAt(100, 124), 240, { width: 1200, height: 300 }, 220);
    expect(p.maxHeight).toBeLessThan(240);
    expect(p.maxHeight).toBeLessThanOrEqual(300 - 124 - 8);
    expect(p.top).toBe(128);
    expect(p.top + p.maxHeight).toBeLessThanOrEqual(300 - 8);
  });

  test("an unmeasurable field yields no width rather than a zero-width list", () => {
    const p = placeMenuBox({ top: 0, bottom: 0, left: 0, width: 0 }, 0, viewport, 220);
    expect(p.width).toBeUndefined();
  });
});
