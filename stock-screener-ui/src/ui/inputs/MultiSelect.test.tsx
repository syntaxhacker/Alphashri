// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { MultiSelect, tagFoldCount } from "./MultiSelect";
import type { UIMultiSelectProps } from "../types";

afterEach(cleanup);

describe("MultiSelect — legacy props are outside the public type", () => {
  test("the swallowed Mantine props are rejected by UIMultiSelectProps", () => {
    const props: UIMultiSelectProps = { data: ["a"] };
    // @ts-expect-error allowDeselect is not a public MultiSelect prop
    expect(props.allowDeselect).toBeUndefined();
    // @ts-expect-error maxDropdownHeight is not a public MultiSelect prop
    expect(props.maxDropdownHeight).toBeUndefined();
    // @ts-expect-error comboboxProps is not a public MultiSelect prop
    expect(props.comboboxProps).toBeUndefined();
    // @ts-expect-error withinPortal is not public; the listbox is always portalled
    expect(props.withinPortal).toBeUndefined();
  });
});

describe("MultiSelect search handling", () => {
  test("forwards genuine typing to onSearchChange with reason 'input'", () => {
    const onSearchChange = vi.fn();
    render(() => (
      <MultiSelect
        data={[]}
        searchValue=""
        onSearchChange={onSearchChange}
        searchable
        placeholder="Search"
      />
    ));
    const box = screen.getByRole("combobox");
    (box as HTMLInputElement).value = "abc";
    fireEvent.input(box);
    expect(onSearchChange).toHaveBeenCalledWith("abc", "input");
  });

  test("does not forward the empty blur/reset (would wipe caller search state)", () => {
    const onSearchChange = vi.fn();
    render(() => (
      <MultiSelect
        data={[]}
        searchValue="abc"
        onSearchChange={onSearchChange}
        searchable
        placeholder="Search"
      />
    ));
    fireEvent.blur(screen.getByRole("combobox"));
    expect(onSearchChange).not.toHaveBeenCalledWith("", expect.anything());
    expect(onSearchChange).not.toHaveBeenCalledWith("", undefined);
  });

  test("keeps a selected chip when async options omit it", () => {
    const onChange = vi.fn();
    const [data, setData] = createSignal([{ value: "TCS", label: "TCS" }]);

    render(() => (
      <>
        <MultiSelect data={data()} value={["TCS"]} onChange={onChange} searchable />
        <button data-testid="switch" onClick={() => setData([{ value: "INFY", label: "INFY" }])} />
      </>
    ));
    expect(screen.getByText("TCS")).toBeInTheDocument();

    // New search page only returns INFY: the TCS chip must survive (union).
    fireEvent.click(screen.getByTestId("switch"));
    expect(screen.getByText("TCS")).toBeInTheDocument();
  });

  test("hideTags renders no inline selected tags", () => {
    render(() => (
      <MultiSelect
        data={[{ value: "BSE", label: "BSE" }]}
        value={["BSE"]}
        onChange={vi.fn()}
        hideTags
      />
    ));
    // The tag renders the selected label; with hideTags it must be absent.
    // (The "keeps a selected chip" test above is the positive control.)
    expect(screen.queryByText("BSE")).toBeNull();
  });
});

const SECTORS = [
  { value: "financials", label: "Financials" },
  { value: "it", label: "IT" },
  { value: "energy", label: "Energy" },
];

function SectorHarness(props: { onChange?: (v: string[]) => void }) {
  const [value, setValue] = createSignal<string[]>([]);
  return (
    <MultiSelect
      data={SECTORS}
      value={value()}
      onChange={(v) => {
        setValue(v);
        props.onChange?.(v);
      }}
      placeholder="All sectors"
      clearable
    />
  );
}

const listboxEl = () => document.querySelector<HTMLElement>('[data-part="multiselect-listbox"]');
const chipLabels = () =>
  [...document.querySelectorAll<HTMLElement>('[data-part="multiselect-tag"]')].map((c) => c.firstElementChild?.textContent ?? "");

function optionRow(label: string): HTMLElement {
  const row = [...document.querySelectorAll<HTMLElement>('li[role="option"]')].find((li) => li.textContent?.includes(label));
  if (!row) throw new Error(`option ${label} not rendered`);
  return row;
}

async function openMenu(): Promise<HTMLElement> {
  fireEvent.focus(screen.getByRole("combobox"));
  const menu = await screen.findByRole("listbox");
  return menu;
}

/**
 * The listbox is portalled to <body> so the filter rail's `overflow-y-auto`
 * cannot clip it. Outside-click detection used to test only the root, so a
 * mousedown inside the menu counted as "outside": the menu unmounted before the
 * checkbox's click could commit and the selection vanished.
 */
describe("MultiSelect — portalled listbox selection", () => {
  test("a mousedown inside the listbox does not dismiss it", async () => {
    render(() => <SectorHarness />);
    await openMenu();
    fireEvent.mouseDown(optionRow("Financials"));
    expect(listboxEl()).not.toBeNull();
  });

  test("selecting one option commits and renders a chip", async () => {
    const onChange = vi.fn();
    render(() => <SectorHarness onChange={onChange} />);
    await openMenu();
    fireEvent.mouseDown(optionRow("Financials"));
    fireEvent.click(optionRow("Financials"));
    expect(onChange).toHaveBeenCalledWith(["financials"]);
    expect(chipLabels()).toEqual(["Financials"]);
    expect(listboxEl()).not.toBeNull();
  });

  test("selecting a second option keeps the first selection", async () => {
    const onChange = vi.fn();
    render(() => <SectorHarness onChange={onChange} />);
    await openMenu();
    fireEvent.mouseDown(optionRow("Financials"));
    fireEvent.click(optionRow("Financials"));
    fireEvent.mouseDown(optionRow("Energy"));
    fireEvent.click(optionRow("Energy"));
    expect(onChange).toHaveBeenLastCalledWith(["financials", "energy"]);
    expect(chipLabels()).toEqual(["Financials", "Energy"]);
  });

  test("a disabled option row is announced disabled and never toggles", async () => {
    const onChange = vi.fn();
    render(() => (
      <MultiSelect
        data={[
          { value: "it", label: "IT", disabled: true },
          { value: "banks", label: "Banks" },
        ]}
        onChange={onChange}
      />
    ));
    await openMenu();

    const disabled = optionRow("IT");
    expect(disabled).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(disabled);
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.click(optionRow("Banks"));
    expect(onChange).toHaveBeenCalledWith(["banks"]);
  });

  test("deselecting an option removes only that chip", async () => {
    const onChange = vi.fn();
    render(() => <SectorHarness onChange={onChange} />);
    await openMenu();
    for (const label of ["Financials", "Energy"]) {
      fireEvent.mouseDown(optionRow(label));
      fireEvent.click(optionRow(label));
    }
    fireEvent.mouseDown(optionRow("Financials"));
    fireEvent.click(optionRow("Financials"));
    expect(onChange).toHaveBeenLastCalledWith(["energy"]);
    expect(chipLabels()).toEqual(["Energy"]);
  });

  test("clicking outside the portal still closes the menu", async () => {
    render(() => <SectorHarness />);
    await openMenu();
    fireEvent.mouseDown(document.body);
    expect(listboxEl()).toBeNull();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  test("scrolling inside the listbox keeps it open", async () => {
    render(() => <SectorHarness />);
    await openMenu();
    fireEvent.scroll(listboxEl()!);
    expect(listboxEl()).not.toBeNull();
  });

  test("a menu orphaned by a detached trigger is cleared before another opens", async () => {
    // A rootless tree never disposes, so its portalled menu would otherwise sit
    // in <body> and answer queries for the next picker's options.
    const first = render(() => <SectorHarness />);
    await openMenu();
    first.container.remove();
    expect(listboxEl()).not.toBeNull();

    render(() => <SectorHarness />);
    await openMenu();
    expect(document.querySelectorAll('[data-part="multiselect-listbox"]').length).toBe(1);
  });
});

/**
 * The option row is a non-focusable <li> that owns its own click. A real
 * press on it therefore runs the browser's focus change: the query input
 * blurs with `relatedTarget = null`, and the blur-close unmounted the listbox
 * before the click could commit. The row has to cancel that press.
 */
describe("MultiSelect — pressing an option row keeps the menu mounted", () => {
  /** Browser press semantics: focus only moves when mousedown is not cancelled. */
  function press(target: Element, focused: HTMLElement) {
    if (fireEvent.mouseDown(target)) fireEvent.blur(focused, { relatedTarget: null });
  }

  test("a press on a non-focusable option row leaves the row clickable", async () => {
    const onChange = vi.fn();
    render(() => <SectorHarness onChange={onChange} />);
    await openMenu();

    press(optionRow("Financials"), screen.getByRole("combobox"));

    // A closed menu has no row left for the click to land on.
    expect(listboxEl()).not.toBeNull();
    fireEvent.click(optionRow("Financials"));
    expect(onChange).toHaveBeenCalledWith(["financials"]);
    expect(chipLabels()).toEqual(["Financials"]);
  });

  test("a blur to a non-focusable element outside still closes the menu", async () => {
    render(() => <SectorHarness />);
    await openMenu();
    fireEvent.blur(screen.getByRole("combobox"), { relatedTarget: null });
    expect(listboxEl()).toBeNull();
  });
});

/**
 * The tag must live INSIDE the bordered field. Painting it above the box made it
 * read as a label instead of a selected value, which is the whole complaint.
 */
/**
 * Arrows moved `highlighted()` but no option ever read it, so the keyboard
 * cursor was invisible and `aria-activedescendant` was never published.
 */
describe("MultiSelect — keyboard cursor", () => {
  const options = () => [...document.querySelectorAll<HTMLElement>('li[role="option"]')];
  const highlightedOption = () => options().find((li) => li.className.includes("bg-fin-surface-alt"));

  test("ArrowDown highlights the first option and names it in aria-activedescendant", async () => {
    render(() => <SectorHarness />);
    await openMenu();
    const combo = screen.getByRole("combobox");

    expect(highlightedOption()).toBeUndefined();
    expect(combo).not.toHaveAttribute("aria-activedescendant");

    fireEvent.keyDown(combo, { key: "ArrowDown" });

    const first = options()[0];
    expect(first).toHaveTextContent("Financials");
    expect(first.className).toContain("bg-fin-surface-alt");
    expect(first.id).toBeTruthy();
    expect(combo).toHaveAttribute("aria-activedescendant", first.id);
  });

  test("ArrowDown walks forward and Enter toggles the highlighted option", async () => {
    const onChange = vi.fn();
    render(() => <SectorHarness onChange={onChange} />);
    await openMenu();
    const combo = screen.getByRole("combobox");

    fireEvent.keyDown(combo, { key: "ArrowDown" });
    fireEvent.keyDown(combo, { key: "ArrowDown" });

    const second = options()[1];
    expect(second).toHaveTextContent("IT");
    expect(second.className).toContain("bg-fin-surface-alt");
    expect(combo).toHaveAttribute("aria-activedescendant", second.id);

    fireEvent.keyDown(combo, { key: "Enter" });
    expect(onChange).toHaveBeenCalledWith(["it"]);
    expect(chipLabels()).toEqual(["IT"]);
  });

  test("ArrowUp clamps at the first option instead of going negative", async () => {
    render(() => <SectorHarness />);
    await openMenu();
    const combo = screen.getByRole("combobox");

    fireEvent.keyDown(combo, { key: "ArrowUp" });
    fireEvent.keyDown(combo, { key: "ArrowUp" });

    const first = options()[0];
    expect(first.className).toContain("bg-fin-surface-alt");
    expect(combo).toHaveAttribute("aria-activedescendant", first.id);
  });

  test("ArrowDown clamps at the last option", async () => {
    render(() => <SectorHarness />);
    await openMenu();
    const combo = screen.getByRole("combobox");

    for (let i = 0; i < 6; i++) fireEvent.keyDown(combo, { key: "ArrowDown" });

    const all = options();
    expect(all[all.length - 1].className).toContain("bg-fin-surface-alt");
    expect(combo).toHaveAttribute("aria-activedescendant", all[all.length - 1].id);
  });

  test("the combobox points at the listbox it owns", async () => {
    render(() => <SectorHarness />);
    await openMenu();
    const combo = screen.getByRole("combobox");
    const listbox = screen.getByRole("listbox");
    expect(listbox.id).toBeTruthy();
    expect(combo).toHaveAttribute("aria-controls", listbox.id);
  });

  // The listbox is unmounted while closed, so a closed combobox must not
  // advertise its id — a dangling IDREF (axe aria-valid-attr-value).
  test("aria-controls is absent while closed and returns once the listbox mounts", async () => {
    render(() => <SectorHarness />);
    const combo = screen.getByRole("combobox");
    expect(combo).not.toHaveAttribute("aria-controls");
    expect(listboxEl()).toBeNull();

    await openMenu();
    expect(combo).toHaveAttribute("aria-controls", screen.getByRole("listbox").id);
  });

  // axe: aria-allowed-attr. aria-multiselectable belongs to role=listbox; on the
  // combobox <input> it is a disallowed attribute on every multi-select route.
  test("only the listbox owns aria-multiselectable, never the combobox", async () => {
    render(() => <SectorHarness />);
    await openMenu();

    expect(screen.getByRole("combobox")).not.toHaveAttribute("aria-multiselectable");
    expect(screen.getByRole("listbox")).toHaveAttribute("aria-multiselectable", "true");
  });
});

describe("MultiSelect — tag picker geometry", () => {
  test("renders the tags as descendants of the field root", () => {
    const { container } = render(() => (
      <MultiSelect
        data={[{ value: "NIFTY 50", label: "NIFTY 50" }]}
        value={["NIFTY 50"]}
        onChange={vi.fn()}
      />
    ));
    const field = container.querySelector('[data-part="multiselect-field"]')!;
    const tag = container.querySelector('[data-part="multiselect-tag"]')!;
    expect(field).not.toBeNull();
    expect(tag).not.toBeNull();
    expect(field.contains(tag)).toBe(true);
  });

  test("carries a chevron and a clear button when a value exists", () => {
    const { container } = render(() => (
      <MultiSelect
        data={[{ value: "BSE", label: "BSE" }]}
        value={["BSE"]}
        onChange={vi.fn()}
        clearable
      />
    ));
    expect(container.querySelector('[data-part="chevron"]')).not.toBeNull();
    expect(screen.getByRole("button", { name: "Clear selection" })).toBeInTheDocument();
  });

  test("no clear button when the selection is empty", () => {
    render(() => <MultiSelect data={["BSE"]} value={[]} onChange={vi.fn()} clearable />);
    expect(screen.queryByRole("button", { name: "Clear selection" })).toBeNull();
  });

  test("keeps the placeholder visible in the empty field", () => {
    const { container } = render(() => (
      <MultiSelect data={["BSE"]} value={[]} onChange={vi.fn()} placeholder="Universes" />
    ));
    const combo = container.querySelector('[role="combobox"]') as HTMLInputElement;
    expect(combo.placeholder).toBe("Universes");
    expect(container.querySelector('[data-part="multiselect-tag"]')).toBeNull();
  });

  test("forwards aria-label to the combobox", () => {
    const { container } = render(() => (
      <MultiSelect data={["BSE"]} value={[]} onChange={vi.fn()} aria-label="Universes picker" />
    ));
    expect(container.querySelector('[role="combobox"]')).toHaveAttribute("aria-label", "Universes picker");
  });

  test("tagFoldCount folds only when the tags exceed the two-row ceiling", () => {
    // Three 57px tags in a 280px field: all fit on one row.
    expect(tagFoldCount([57, 57, 57], 280)).toBe(0);
    // The same tags in a 111px field: one per row, so two tags fit (the second
    // row also holds the +N chip) and the third folds.
    expect(tagFoldCount([57, 57, 57], 111)).toBe(1);
    expect(tagFoldCount([], 280)).toBe(0);
  });
});

describe("MultiSelect — control scale and states", () => {
  test("uses the full height scale, including lg 38", () => {
    for (const [size, expected] of [["xs", "24px"], ["sm", "30px"], ["md", "34px"], ["lg", "38px"], ["xl", "42px"]] as const) {
      const { container, unmount } = render(() => <MultiSelect data={["a"]} size={size} />);
      const field = container.querySelector<HTMLElement>('[data-part="multiselect-field"]')!;
      expect(field.style.minHeight, size).toBe(expected);
      unmount();
    }
  });

  test("hover lifts the field border and leaving restores it", () => {
    const { container } = render(() => <MultiSelect data={["a"]} />);
    const field = container.querySelector<HTMLElement>('[data-part="multiselect-field"]')!;
    fireEvent.mouseEnter(field);
    expect(field.style.borderColor).toBe("var(--color-fin-border-strong)");
    fireEvent.mouseLeave(field);
    expect(field.style.borderColor).toBe("var(--color-fin-border-control)");
  });

  test("a disabled field dims to the shared 45%", () => {
    const { container } = render(() => <MultiSelect data={["a"]} disabled />);
    const field = container.querySelector<HTMLElement>('[data-part="multiselect-field"]')!;
    expect(field.className).toContain("opacity-[0.45]");
    expect(screen.getByRole("combobox")).toBeDisabled();
  });

  test("Backspace on an empty query removes the last chip", async () => {
    const onChange = vi.fn();
    render(() => <SectorHarness onChange={onChange} />);
    await openMenu();
    for (const label of ["Financials", "Energy"]) {
      fireEvent.mouseDown(optionRow(label));
      fireEvent.click(optionRow(label));
    }
    expect(chipLabels()).toEqual(["Financials", "Energy"]);

    const combo = screen.getByRole("combobox");
    fireEvent.keyDown(combo, { key: "Backspace" });
    expect(onChange).toHaveBeenLastCalledWith(["financials"]);
    expect(chipLabels()).toEqual(["Financials"]);
  });

  test("Home/End move the keyboard cursor", async () => {
    render(() => <SectorHarness />);
    await openMenu();
    const combo = screen.getByRole("combobox");
    const options = () => [...document.querySelectorAll<HTMLElement>('li[role="option"]')];

    fireEvent.keyDown(combo, { key: "End" });
    expect(options().at(-1)!.className).toContain("bg-fin-surface-alt");
    fireEvent.keyDown(combo, { key: "Home" });
    expect(options()[0].className).toContain("bg-fin-surface-alt");
  });

  test("blurring to an element outside the picker closes it", async () => {
    render(() => <SectorHarness />);
    await openMenu();
    fireEvent.blur(screen.getByRole("combobox"), { relatedTarget: document.body });
    expect(listboxEl()).toBeNull();
  });

  test("the clear button is a 24px target", () => {
    render(() => (
      <MultiSelect data={[{ value: "BSE", label: "BSE" }]} value={["BSE"]} onChange={vi.fn()} clearable />
    ));
    const clear = screen.getByRole("button", { name: "Clear selection" });
    expect(clear.className).toContain("h-6");
    expect(clear.className).toContain("w-6");
    expect(clear.className).toContain("focus-visible:ring-2");
    expect(clear.className).toContain("focus-visible:ring-[var(--color-fin-state-focus)]");
  });

  test("an error points aria-errormessage at the message node", () => {
    render(() => (
      <MultiSelect data-testid="ms" id="sectors" data={["IT"]} value={[]} onChange={vi.fn()} error="Pick a sector" />
    ));
    const combo = screen.getByTestId("ms").querySelector('[role="combobox"]')!;
    expect(combo).toHaveAttribute("aria-errormessage", "sectors-error");
  });
});

describe("MultiSelect — form error accessibility", () => {
  test("a string error is associated with the combobox, not the wrapper", () => {
    render(() => (
      <MultiSelect data-testid="ms" id="sectors" data={["IT"]} value={[]} onChange={vi.fn()} error="Pick a sector" />
    ));
    const combo = screen.getByTestId("ms").querySelector('[role="combobox"]')!;
    const message = screen.getByText("Pick a sector");

    expect(message.id).toBe("sectors-error");
    expect(combo).toHaveAttribute("aria-invalid", "true");
    expect(combo).toHaveAttribute("aria-describedby", message.id);
    expect(screen.getByTestId("ms")).not.toHaveAttribute("aria-invalid");
  });

  test("a JSX error renders as elements, never [object Object]", () => {
    const { container } = render(() => (
      <MultiSelect
        data-testid="ms"
        id="sectors"
        data={["IT"]}
        value={[]}
        onChange={vi.fn()}
        error={<span data-testid="jsx-error"><b>Invalid</b> sector</span>}
      />
    ));
    const combo = screen.getByTestId("ms").querySelector('[role="combobox"]')!;

    expect(screen.getByTestId("jsx-error").querySelector("b")).not.toBeNull();
    expect(container.textContent).not.toContain("[object Object]");
    expect(combo).toHaveAttribute("aria-invalid", "true");
    expect(combo).toHaveAttribute("aria-describedby", "sectors-error");
  });

  test("a description is described by the combobox with aria-invalid false", () => {
    render(() => (
      <MultiSelect data-testid="ms" id="sectors" data={["IT"]} value={[]} onChange={vi.fn()} description="Choose many" />
    ));
    const combo = screen.getByTestId("ms").querySelector('[role="combobox"]')!;

    expect(combo).toHaveAttribute("aria-invalid", "false");
    expect(combo).toHaveAttribute("aria-describedby", "sectors-error");
    expect(screen.getByText("Choose many")).toHaveAttribute("id", "sectors-error");
  });
});

/**
 * Solid ignores a returned function from an effect, so the observer and the
 * outside-dismiss listener used to outlive the component that created them.
 */
describe("MultiSelect — lifecycle", () => {
  test("unmount disconnects the tag-measuring observer", () => {
    class RecordingResizeObserver {
      static instances: RecordingResizeObserver[] = [];
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
      constructor(_cb: ResizeObserverCallback) {
        RecordingResizeObserver.instances.push(this);
      }
    }
    const original = globalThis.ResizeObserver;
    globalThis.ResizeObserver = RecordingResizeObserver as never;
    try {
      const { unmount } = render(() => <MultiSelect data={["a"]} value={[]} onChange={vi.fn()} />);
      expect(RecordingResizeObserver.instances.length).toBeGreaterThan(0);
      unmount();
      for (const instance of RecordingResizeObserver.instances) {
        expect(instance.disconnect).toHaveBeenCalled();
      }
    } finally {
      globalThis.ResizeObserver = original;
    }
  });

  test("open/close cycles balance the outside-dismiss listener", async () => {
    const addSpy = vi.spyOn(document, "addEventListener");
    const removeSpy = vi.spyOn(document, "removeEventListener");
    render(() => <MultiSelect data={["a"]} value={[]} onChange={vi.fn()} data-testid="ms-life" />);
    const combo = screen.getByTestId("ms-life").querySelector('[role="combobox"]')!;

    for (let i = 0; i < 5; i += 1) {
      fireEvent.focus(combo);
      await screen.findByRole("listbox");
      fireEvent.keyDown(combo, { key: "Escape" });
    }

    const count = (spy: ReturnType<typeof vi.spyOn>) =>
      spy.mock.calls.filter(([type]) => type === "mousedown").length;
    expect(count(addSpy)).toBeGreaterThan(0);
    expect(count(removeSpy)).toBe(count(addSpy));
    addSpy.mockRestore();
    removeSpy.mockRestore();
  });
});

