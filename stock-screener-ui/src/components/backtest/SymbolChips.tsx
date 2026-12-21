import { createEffect, createSignal, onCleanup } from "solid-js";
import { Box, MultiSelect } from "@/ui";
import { searchSymbols } from "../../api/symbols";

/**
 * One dense symbols row: the MultiSelect owns the tags (16px), the inline `+N`
 * fold and the clear affordance, so there is no second overflow row or
 * external clear button duplicating it.
 */
export function SymbolChips(props: {
  selectedSymbols: string[];
  onSymbolsChange: (symbols: string[]) => void;
}) {
  const [symbolSearch, setSymbolSearch] = createSignal("");
  const [symbolOptions, setSymbolOptions] = createSignal<{ value: string; label: string }[]>([]);
  const [searchingSymbols, setSearchingSymbols] = createSignal(false);

  // Debounced symbol search — local effect (the @/ui useDebouncedValue never fires
  // after mount and returns a signal tuple, not the value).
  createEffect(() => {
    const q = symbolSearch().trim();
    if (q.length < 1) {
      setSymbolOptions([]);
      setSearchingSymbols(false);
      return;
    }
    let cancelled = false;
    setSearchingSymbols(true);
    const timer = setTimeout(() => {
      searchSymbols(q, 20)
        .then((results) => {
          if (cancelled) return;
          setSymbolOptions(
            results.map((r) => ({
              value: r.symbol,
              label: `${r.symbol} - ${r.name}`,
            })),
          );
        })
        .catch((err) => {
          if (cancelled) return;
          console.error("Failed to search symbols:", err);
          setSymbolOptions([]);
        })
        .finally(() => {
          if (!cancelled) setSearchingSymbols(false);
        });
    }, 300);
    onCleanup(() => {
      cancelled = true;
      clearTimeout(timer);
    });
  });

  const handleSymbolsChange = (next: string[]) => {
    props.onSymbolsChange(next);
    // A remote-search picker holds query-specific labels; clear the result
    // set after choosing so selected tags render as clean symbols and the next
    // search starts fresh.
    setSymbolSearch("");
    setSymbolOptions([]);
    setSearchingSymbols(false);
    setActiveChip(-1);
  };

  // One composite tab stop: the MultiSelect input owns the tab stop and the
  // chips are edited with Left/Right + Delete, mirroring the repo's roving
  // segmented controls. clearable is off so the per-tag remove buttons and the
  // field clear button do not add N+1 stops to the same picker.
  let rootEl: HTMLDivElement | undefined;
  const [activeChip, setActiveChip] = createSignal(-1);
  const inputEl = () => document.getElementById("symbol-multiselect") as HTMLInputElement | null;
  const tagEls = () =>
    Array.from(rootEl?.querySelectorAll<HTMLElement>('[data-part="multiselect-tag"]') ?? []);
  const paintActiveChip = () => {
    const tags = tagEls();
    tags.forEach((tag, index) => {
      tag.style.outline =
        index === activeChip() ? "1px solid var(--color-fin-primary)" : "";
      tag.style.outlineOffset = index === activeChip() ? "1px" : "";
    });
  };
  // MultiSelect's own clear button stays clickable but leaves the tab order:
  // the composite stop already exposes every chip through Left/Right + Delete.
  createEffect(() => {
    void props.selectedSymbols;
    queueMicrotask(() =>
      rootEl
        ?.querySelector<HTMLElement>('button[aria-label="Clear selection"]')
        ?.setAttribute("tabindex", "-1"),
    );
  });
  const handleCompositeKeyDown = (e: KeyboardEvent) => {
    const input = inputEl();
    if (!input || e.target !== input || input.value !== "") return;
    const tags = tagEls();
    if (tags.length === 0) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const direction = e.key === "ArrowLeft" ? -1 : 1;
      // No active chip: Left enters from the end, Right from the start.
      const start = activeChip() < 0 ? (direction === -1 ? tags.length : -1) : activeChip();
      setActiveChip(Math.min(tags.length - 1, Math.max(0, start + direction)));
      paintActiveChip();
      return;
    }
    if (e.key === "Delete" && activeChip() >= 0) {
      e.preventDefault();
      const symbol = props.selectedSymbols[activeChip()];
      if (symbol) props.onSymbolsChange(props.selectedSymbols.filter((s) => s !== symbol));
      queueMicrotask(() => {
        setActiveChip((index) => Math.min(index, Math.max(props.selectedSymbols.length - 2, 0)));
        paintActiveChip();
      });
      return;
    }
    if (e.key === "Escape") {
      setActiveChip(-1);
      paintActiveChip();
    }
  };

  return (
    <Box
      ref={(el: HTMLDivElement | undefined) => (rootEl = el)}
      className="min-w-0 flex-1"
      onKeyDown={handleCompositeKeyDown}
    >
      <MultiSelect
        id="symbol-multiselect"
        // The shared field draws 18px tags; this row is the 16px dense variant.
        className="config-symbol-multiselect [&_[data-part=multiselect-tag]]:!h-4 [&_[data-part=multiselect-overflow]]:!h-4"
        data={symbolOptions()}
        value={props.selectedSymbols}
        onChange={handleSymbolsChange}
        searchable
        searchValue={symbolSearch()}
        onSearchChange={(value) => setSymbolSearch(value)}
        closeOnSelect
        clearable={false}
        hidePickedOptions
        size="xs"
        style={{ width: "100%" }}
        nothingFoundMessage={searchingSymbols() ? "Searching…" : "No symbols found"}
        data-testid="symbol-multiselect"
      />
    </Box>
  );
}
