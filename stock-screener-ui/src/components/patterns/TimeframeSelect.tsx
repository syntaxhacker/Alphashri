import { createMemo, createSignal, For } from "solid-js";
import { Box, Checkbox, Menu, MenuDropdown, MenuTarget, Text, typeSize } from "@/ui";
import { IconChevronDown } from "@/ui/icons";
import type { TFSpec } from "@/types/chartPatterns";
import { DEFAULT_TIMEFRAME } from "@/state/chartPatterns";
import { usePatternsNarrow } from "./narrowLayout";
import { ALL_TIMEFRAMES_VALUE, FALLBACK_TIMEFRAMES } from "@/config/patterns";

export { ALL_TIMEFRAMES_VALUE, FALLBACK_TIMEFRAMES };

export interface TimeframeSelectProps {
  timeframes: TFSpec[];
  value: string[];
  onChange: (value: string[]) => void;
  /** Offer "All timeframes"; the caller's handler switches to Matrix, the only view with All-sections. */
  allowAll?: boolean;
  /** Timeframe restored when All toggles off (the caller's primary); falls back to the default when absent/unknown. */
  fallbackTimeframe?: string;
}

const TF_MIN_WIDTH = { wide: 136, narrow: 120 };
const TF_MAX_WIDTH = { wide: 210, narrow: 168 };

export function TimeframeSelect(props: TimeframeSelectProps) {
  const narrow = usePatternsNarrow();
  const source = () => (props.timeframes.length > 0 ? props.timeframes : FALLBACK_TIMEFRAMES);
  // Handler reads must go through owned memos: reading a dynamic JSX prop
  // directly in a click handler creates a fresh ownerless computation per
  // read (Solid warns and leaks them; `toggle` read `props.value` ~6x/click).
  const selectedValues = createMemo(() => {
    const value = props.value;
    return value && value.length > 0 ? value : [DEFAULT_TIMEFRAME];
  });
  const selected = () => selectedValues();
  const allowAll = createMemo(() => !!props.allowAll);
  const ids = createMemo(() => source().map((tf) => tf.id));
  const sentinelAll = () => allowAll() && selected().includes(ALL_TIMEFRAMES_VALUE);
  const allActive = () =>
    allowAll() &&
    (sentinelAll() ||
      (ids().length > 0 && ids().every((id) => selected().includes(id))));
  const ordered = () => {
    const concrete = ids().filter((id) => selected().includes(id));
    return concrete.length > 0 ? concrete : [DEFAULT_TIMEFRAME];
  };
  const labels = createMemo(() => new Map(source().map((tf) => [tf.id, tf.label || tf.id])));
  const summary = () =>
    allActive()
      ? "All timeframes"
      : ordered().length <= 2
        ? ordered().map((id) => labels().get(id) ?? id).join(", ")
        : `${ordered().length} timeframes`;

  const fallbackSingle = () =>
    props.fallbackTimeframe && ids().includes(props.fallbackTimeframe)
      ? props.fallbackTimeframe
      : ids().includes(DEFAULT_TIMEFRAME)
        ? DEFAULT_TIMEFRAME
        : (ids()[0] ?? DEFAULT_TIMEFRAME);

  // Branch on the sentinel, not allActive(): every concrete TF ticked also
  // reads as "all active" for display, but its All-row click must still emit
  // the sentinel (callers switch to Matrix), not collapse to one timeframe.
  // Entering All is a terminal view switch (callers flip to the Matrix-All
  // TF-columns view), so it closes the menu — otherwise the open dropdown
  // covers the columns it just switched to. Concrete rows (and toggling All
  // back off) stay open for additive picks.
  const [menuOpen, setMenuOpen] = createSignal(false);
  const toggleAll = () => {
    const enteringAll = !sentinelAll();
    props.onChange(enteringAll ? [ALL_TIMEFRAMES_VALUE] : [fallbackSingle()]);
    if (enteringAll) setMenuOpen(false);
  };

  const toggle = (id: string) => {
    // A concrete pick while the sentinel is active exits All to just that TF.
    if (sentinelAll()) {
      props.onChange([id]);
      return;
    }
    const current = selected().filter((item) => item !== ALL_TIMEFRAMES_VALUE);
    const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
    // Minimum one timeframe: unchecking the last one restores the fallback
    // (the caller's primary, else the default) — the same rule as toggling
    // All off — instead of emitting an empty selection that leaves the
    // results/matrix hooks with no primary timeframe.
    if (next.length === 0) {
      props.onChange([fallbackSingle()]);
      return;
    }
    const emitted = ids().filter((item) => next.includes(item));
    // A selection holding only unknown ids (stale URL/catalog) would emit []
    // after the catalog intersection; fall back instead of emitting empty.
    props.onChange(emitted.length > 0 ? emitted : [fallbackSingle()]);
  };

  return (
    <Menu opened={menuOpen()} onChange={setMenuOpen} closeOnItemClick={false} data-testid="patterns-timeframe-menu">
      <MenuTarget>
        {/* Bare native button (Button outline/xs classes verbatim): a
            component child made MenuTarget fall back to a second wrapper
            button around it in the live DOM (nested-interactive). */}
        <button
          type="button"
          aria-label={`Timeframe · ${summary()} — select timeframes`}
          title="Timeframes used for pattern detection (select one or more)"
          data-testid="patterns-timeframe-select"
          class="inline-flex items-center justify-center whitespace-nowrap transition-[background-color,border-color,color,filter] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-fin-state-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-fin-bg disabled:cursor-not-allowed disabled:opacity-[0.45] rounded-[6px] border bg-transparent border-[var(--ui-button-neutral-border)] text-[var(--ui-button-neutral-text)] enabled:hover:bg-[var(--ui-button-neutral-surface-alt)] enabled:active:bg-fin-surface-alt h-[24px] px-2 text-xs gap-1"
          style={{
            "min-width": `${narrow() ? TF_MIN_WIDTH.narrow : TF_MIN_WIDTH.wide}px`,
            "max-width": `${narrow() ? TF_MAX_WIDTH.narrow : TF_MAX_WIDTH.wide}px`,
            "justify-content": "space-between",
            "text-transform": "none",
            "font-size": `${typeSize("micro")}px`,
            "font-weight": 600,
          }}
        >
          {`Timeframe · ${summary()}`}
          <span class="flex-shrink-0">
            <IconChevronDown size={12} />
          </span>
        </button>
      </MenuTarget>
      <MenuDropdown data-testid="patterns-timeframe-dropdown">
        {/* 400px fits the full ladder (All + 11 timeframes) without scrolling;
            the dvh cap keeps the dropdown on-screen at short viewports,
            where overflow-y-auto takes over. */}
        <Box
          data-testid="patterns-timeframe-dropdown-list"
          className="max-h-[min(400px,calc(100dvh-120px))] min-w-[170px] overflow-y-auto py-[2px]"
        >
          {props.allowAll ? (
            <Box
              data-testid={`patterns-timeframe-option-${ALL_TIMEFRAMES_VALUE}`}
              onClick={toggleAll}
              className="flex cursor-pointer items-center gap-1 px-1 py-[2px] transition-colors hover:bg-fin-surface-alt"
            >
              <Checkbox
                size="xs"
                checked={allActive()}
                aria-label="All timeframes"
                onChange={toggleAll}
                onClick={(event) => event.stopPropagation()}
              />
              <Text size="xs">All timeframes</Text>
            </Box>
          ) : null}
          <For each={source()}>
            {(tf) => {
              const checked = () => selected().includes(tf.id);
              // True when this is the only catalogued TF selected: a click on
              // its input must not leave the native checkbox unchecked.
              const isLastSelected = () =>
                !sentinelAll() &&
                checked() &&
                ids().filter((item) => selected().includes(item)).length === 1;
              return (
                <Box
                  data-testid={`patterns-timeframe-option-${tf.id}`}
                  onClick={() => toggle(tf.id)}
                  className="flex cursor-pointer items-center gap-1 px-1 py-[2px] transition-colors hover:bg-fin-surface-alt"
                >
                  <Checkbox
                    size="xs"
                    checked={checked()}
                    aria-label={tf.label || tf.id}
                    onChange={() => toggle(tf.id)}
                    onClick={(event) => {
                      event.stopPropagation();
                      // The browser flips the controlled input before `change`
                      // fires; when the toggle restores the fallback (same
                      // selection) no reactive update reasserts `checked`, so
                      // restore it here or the input desyncs from the tick.
                      if (isLastSelected()) {
                        const input = event.currentTarget as HTMLInputElement | null;
                        if (input) input.checked = true;
                      }
                    }}
                  />
                  <Text size="xs">{tf.label || tf.id}</Text>
                </Box>
              );
            }}
          </For>
        </Box>
      </MenuDropdown>
    </Menu>
  );
}
