import { createEffect, createSignal, onCleanup } from "solid-js";
import { MultiSelect } from "@/ui";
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
  };

  return (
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
      clearable
      hidePickedOptions
      size="xs"
      style={{ width: "100%" }}
      nothingFoundMessage={searchingSymbols() ? "Searching…" : "No symbols found"}
      data-testid="symbol-multiselect"
    />
  );
}
