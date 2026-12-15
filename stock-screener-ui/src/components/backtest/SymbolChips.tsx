import { createEffect, createSignal, For, Show, onCleanup } from "solid-js";
import { MultiSelect, Tooltip, Badge, ActionIcon, Box, Group, Button } from "@/ui";
import { IconX, IconChevronDown, IconChevronUp } from "@/components/common/Icons";
import * as palette from "@/ui/palette";
import { searchSymbols } from "../../api/symbols";
const MAX_VISIBLE_CHIPS = 5;

export function SymbolChips(props: {
  selectedSymbols: string[];
  onSymbolsChange: (symbols: string[]) => void;
}) {
  const [symbolSearch, setSymbolSearch] = createSignal("");
  const [symbolOptions, setSymbolOptions] = createSignal<{ value: string; label: string }[]>([]);
  const [symbolsExpanded, setSymbolsExpanded] = createSignal(false);

  // Debounced symbol search — local effect (the @/ui useDebouncedValue never fires
  // after mount and returns a signal tuple, not the value).
  createEffect(() => {
    const q = symbolSearch().trim();
    if (q.length < 1) {
      setSymbolOptions([]);
      return;
    }
    const timer = setTimeout(() => {
      searchSymbols(q, 20)
        .then((results) => {
          setSymbolOptions(
            results.map((r) => ({
              value: r.symbol,
              label: `${r.symbol} - ${r.name}`,
            })),
          );
        })
        .catch((err) => {
          console.error("Failed to search symbols:", err);
        });
    }, 300);
    onCleanup(() => clearTimeout(timer));
  });

  // R10: the MultiSelect already renders every selected symbol as a tag
  // (folding trailing ones itself), so the badge row must never repeat
  // symbols it collided with at ≤5. Collapsed: overflow toggle only.
  // Expanded: chips for the OVERFLOW symbols only (slice(MAX..)) — the
  // first MAX_VISIBLE_CHIPS remain represented solely by MultiSelect tags.
  const visibleChips = () =>
    symbolsExpanded() ? props.selectedSymbols.slice(MAX_VISIBLE_CHIPS) : [];
  const hiddenCount = () => props.selectedSymbols.length - MAX_VISIBLE_CHIPS;
  const hasOverflow = () => props.selectedSymbols.length > MAX_VISIBLE_CHIPS;

  const handleRemoveSymbol = (symbol: string) => {
    props.onSymbolsChange(props.selectedSymbols.filter((s) => s !== symbol));
  };

  return (
    <>
      <Group gap={4} align="center" flex={1} miw={0}>
        <Box flex={1} className="min-w-0">
          <MultiSelect
            id="symbol-multiselect"
            className="config-symbol-multiselect"
            data={symbolOptions()}
            value={props.selectedSymbols}
            onChange={props.onSymbolsChange}
            searchable
            searchValue={symbolSearch()}
            onSearchChange={setSymbolSearch}
            clearable
            hidePickedOptions
            size="sm"
            style={{ width: "100%" }}
            nothingFoundMessage="No symbols found"
            data-testid="symbol-multiselect"
          />
        </Box>
        <Show when={props.selectedSymbols.length > 0}>
          <Tooltip label="Clear all symbols">
            <ActionIcon
              size="sm"
              variant="subtle"
              color="secondary"
              onClick={() => props.onSymbolsChange([])}
              aria-label="Clear all symbols"
              data-testid="clear-symbols-btn"
            >
              <IconX size={14} />
            </ActionIcon>
          </Tooltip>
        </Show>
      </Group>
      {/* Exactly one representation (D08/R10): the MultiSelect tags are the
          selection display. This row exists only for overflow (>5) and holds
          just the "+N more" toggle collapsed / overflow-only chips expanded —
          never a second copy of symbols the MultiSelect already shows. */}
      <Show when={hasOverflow()}>
        <Box
          id="symbol-chips"
          className={`config-symbols-chips flex flex-wrap gap-1 mt-1 ${symbolsExpanded() ? "expanded" : ""}`}
          data-testid="symbol-chips"
        >
          <For each={visibleChips()}>
            {(symbol) => (
              <Badge
                variant="outline"
                size="sm"
                className="symbol-chip"
                style={{ color: palette.TEXT, "border-color": palette.BORDER }}
                rightSection={
                  <button
                    type="button"
                    aria-label={`Remove ${symbol}`}
                    onClick={() => handleRemoveSymbol(symbol)}
                    style={{ background: "transparent", border: "none", cursor: "pointer", display: "inline-flex", padding: 0 }}
                  >
                    <IconX size={12} />
                  </button>
                }
                data-testid={`chip-${symbol}`}
              >
                {symbol}
              </Badge>
            )}
          </For>
          {/* A6: real <button> semantics (keyboard Enter/Space + focus) — a
              clickable Badge <span> was unreachable by keyboard. */}
          <Show when={hasOverflow() && !symbolsExpanded()}>
            <Button
              type="button"
              size="xs"
              variant="subtle"
              color="secondary"
              className="symbol-chip symbol-expand-toggle"
              aria-expanded={symbolsExpanded()}
              aria-controls="symbol-chips"
              onClick={() => setSymbolsExpanded(true)}
              rightSection={<IconChevronDown size={12} />}
              data-testid="symbol-expand-more-btn"
              style={{ color: palette.TEXT_MUTED }}
            >
              +{hiddenCount()} more
            </Button>
          </Show>
          <Show when={symbolsExpanded() && hasOverflow()}>
            <Button
              type="button"
              size="xs"
              variant="subtle"
              color="secondary"
              className="symbol-chip symbol-expand-toggle"
              aria-expanded={symbolsExpanded()}
              aria-controls="symbol-chips"
              onClick={() => setSymbolsExpanded(false)}
              rightSection={<IconChevronUp size={12} />}
              data-testid="symbol-expand-less-btn"
              style={{ color: palette.TEXT_MUTED }}
            >
              Less
            </Button>
          </Show>
        </Box>
      </Show>
    </>
  );
}
