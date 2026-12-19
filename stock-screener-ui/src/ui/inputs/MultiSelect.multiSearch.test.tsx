// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createMemo, createSignal } from "solid-js";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { MultiSelect } from "./MultiSelect";

afterEach(cleanup);

const REMOTE_OPTIONS: Record<string, Array<{ value: string; label: string }>> = {
  TATA: [
    { value: "TATASTEEL", label: "TATASTEEL - Tata Steel" },
    { value: "TATAPOWER", label: "TATAPOWER - Tata Power" },
  ],
  INFY: [{ value: "INFY", label: "INFY - Infosys" }],
};

function RemoteHarness(props: {
  onChange?: (values: string[]) => void;
  onSearchChange?: (value: string, reason?: string) => void;
}) {
  const [selected, setSelected] = createSignal<string[]>([]);
  const [search, setSearch] = createSignal("");
  const options = createMemo(() => REMOTE_OPTIONS[search().trim().toUpperCase()] ?? []);
  return (
    <MultiSelect
      data={options()}
      value={selected()}
      onChange={(next) => {
        setSelected(next);
        props.onChange?.(next);
      }}
      searchValue={search()}
      onSearchChange={(value, reason) => {
        setSearch(value);
        props.onSearchChange?.(value, reason);
      }}
      searchable
      closeOnSelect
      hidePickedOptions
      clearable
      placeholder="Search symbols"
      data-testid="remote-multi"
    />
  );
}

const listboxEl = () => document.querySelector<HTMLElement>('[data-part="multiselect-listbox"]');
const chipLabels = () =>
  [...document.querySelectorAll<HTMLElement>('[data-part="multiselect-tag"]')].map(
    (chip) => chip.firstElementChild?.textContent ?? "",
  );

function optionInput(label: string): HTMLInputElement {
  const row = [...document.querySelectorAll<HTMLElement>('li[role="option"]')].find((li) =>
    li.textContent?.includes(label),
  );
  const input = row?.querySelector<HTMLInputElement>('input[type="checkbox"]');
  if (!input) throw new Error(`option ${label} not rendered`);
  return input;
}

function pickOption(label: string) {
  const input = optionInput(label);
  fireEvent.mouseDown(input);
  fireEvent.click(input);
}

async function flushMicrotasks() {
  await Promise.resolve();
  await Promise.resolve();
}

describe("MultiSelect — closeOnSelect multi-search flow", () => {
  test("a mouse pick clears the query, closes the dropdown, and keeps the input focused", async () => {
    const onChange = vi.fn();
    const onSearchChange = vi.fn();
    render(() => <RemoteHarness onChange={onChange} onSearchChange={onSearchChange} />);
    const combo = screen.getByRole("combobox") as HTMLInputElement;
    combo.focus();
    await flushMicrotasks();
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    combo.value = "TATA";
    fireEvent.input(combo);
    expect(screen.getByText("TATASTEEL - Tata Steel")).toBeInTheDocument();
    expect(onSearchChange).toHaveBeenLastCalledWith("TATA", "input");

    pickOption("TATASTEEL - Tata Steel");
    await flushMicrotasks();

    expect(onChange).toHaveBeenCalledWith(["TATASTEEL"]);
    expect(onSearchChange).toHaveBeenLastCalledWith("", "select");
    expect(combo.value).toBe("");
    expect(combo).toHaveAttribute("aria-expanded", "false");
    expect(listboxEl()).toBeNull();
    expect(document.activeElement).toBe(combo);
  });

  test("refocuses the input silently after a mouse pick when focus had moved away", async () => {
    const onChange = vi.fn();
    const onSearchChange = vi.fn();
    render(() => (
      <MultiSelect
        data={[{ value: "NEW", label: "New symbol" }]}
        value={["EXISTING"]}
        onChange={onChange}
        onSearchChange={onSearchChange}
        closeOnSelect
        clearable
        searchable
      />
    ));
    const combo = screen.getByRole("combobox") as HTMLInputElement;
    combo.focus();
    await flushMicrotasks();
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    const clearButton = screen.getByRole("button", { name: "Clear selection" });
    clearButton.focus();
    expect(document.activeElement).toBe(clearButton);
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    pickOption("New symbol");
    expect(onChange).toHaveBeenCalledWith(["EXISTING", "NEW"]);
    expect(onSearchChange).toHaveBeenLastCalledWith("", "select");
    expect(combo.value).toBe("");
    expect(combo).toHaveAttribute("aria-expanded", "false");
    expect(listboxEl()).toBeNull();

    await flushMicrotasks();
    expect(document.activeElement).toBe(combo);
    expect(combo).toHaveAttribute("aria-expanded", "false");
    expect(listboxEl()).toBeNull();
  });

  test("typing the next query after a closeOnSelect pick reopens the dropdown and selects a second symbol", async () => {
    const onChange = vi.fn();
    const onSearchChange = vi.fn();
    render(() => <RemoteHarness onChange={onChange} onSearchChange={onSearchChange} />);
    const combo = screen.getByRole("combobox") as HTMLInputElement;

    combo.value = "TATA";
    fireEvent.input(combo);
    pickOption("TATASTEEL - Tata Steel");
    await flushMicrotasks();
    expect(listboxEl()).toBeNull();
    expect(document.activeElement).toBe(combo);

    combo.value = "INFY";
    fireEvent.input(combo);
    await flushMicrotasks();
    expect(combo).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(screen.getByText("INFY - Infosys")).toBeInTheDocument();
    expect(onSearchChange).toHaveBeenLastCalledWith("INFY", "input");

    pickOption("INFY - Infosys");
    await flushMicrotasks();

    expect(onChange).toHaveBeenLastCalledWith(["TATASTEEL", "INFY"]);
    expect(onSearchChange).toHaveBeenLastCalledWith("", "select");
    expect(combo.value).toBe("");
    expect(combo).toHaveAttribute("aria-expanded", "false");
    expect(listboxEl()).toBeNull();
    expect(chipLabels()).toEqual(["TATASTEEL", "INFY"]);
  });

  test("deselecting an existing value does not trigger the closeOnSelect reset", async () => {
    const onChange = vi.fn();
    const onSearchChange = vi.fn();
    function ControlledHarness() {
      const [value, setValue] = createSignal<string[]>(["TCS"]);
      return (
        <MultiSelect
          data={[
            { value: "TCS", label: "TCS" },
            { value: "INFY", label: "INFY" },
          ]}
          value={value()}
          onChange={(next) => {
            setValue(next);
            onChange(next);
          }}
          onSearchChange={onSearchChange}
          closeOnSelect
          searchable
        />
      );
    }
    render(() => <ControlledHarness />);
    const combo = screen.getByRole("combobox") as HTMLInputElement;
    combo.focus();
    await flushMicrotasks();
    expect(screen.getByRole("listbox")).toBeInTheDocument();

    pickOption("TCS");

    expect(onChange).toHaveBeenCalledWith([]);
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(combo).toHaveAttribute("aria-expanded", "true");
    expect(combo.value).toBe("");
    expect(onSearchChange).not.toHaveBeenCalled();
  });
});

describe("MultiSelect — field click focus behaviour", () => {
  test("clicking the field focuses the input and opens the dropdown", async () => {
    const { container } = render(() => (
      <MultiSelect
        data={[{ value: "TCS", label: "TCS" }]}
        value={[]}
        onChange={vi.fn()}
        placeholder="Pick"
        clearable
      />
    ));
    const combo = screen.getByRole("combobox") as HTMLInputElement;
    const field = container.querySelector<HTMLElement>('[data-part="multiselect-field"]')!;
    expect(document.activeElement).not.toBe(combo);
    expect(listboxEl()).toBeNull();

    fireEvent.click(field);
    await flushMicrotasks();

    expect(document.activeElement).toBe(combo);
    expect(combo).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(screen.getByText("TCS")).toBeInTheDocument();
  });

  test("clicking a selected tag inside the field also focuses the input and opens the dropdown", async () => {
    render(() => (
      <MultiSelect
        data={[{ value: "TCS", label: "TCS" }]}
        value={["TCS"]}
        onChange={vi.fn()}
      />
    ));
    const combo = screen.getByRole("combobox") as HTMLInputElement;
    const tag = document.querySelector<HTMLElement>('[data-part="multiselect-tag"]')!;
    expect(document.activeElement).not.toBe(combo);
    expect(listboxEl()).toBeNull();

    fireEvent.click(tag);
    await flushMicrotasks();

    expect(document.activeElement).toBe(combo);
    expect(combo).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });
});
