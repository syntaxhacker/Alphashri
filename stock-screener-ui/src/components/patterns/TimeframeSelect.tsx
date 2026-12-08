import { createMemo, For } from "solid-js";
import { Box, Checkbox, Menu, MenuDropdown, MenuTarget, Text, typeSize } from "@/ui";
import { IconChevronDown } from "@/ui/icons";
import type { TFSpec } from "@/types/chartPatterns";
import { DEFAULT_TIMEFRAME } from "@/state/chartPatterns";
import { usePatternsNarrow } from "./narrowLayout";

/**
 * Full timeframe ladder fallback. The server (`GET /timeframes`) is the source
 * of truth; this is only used before the catalog resolves so the selector is
 * never empty. Mirrors CONTRACT §1.
 */
export const FALLBACK_TIMEFRAMES: TFSpec[] = [
  { id: "1m", label: "1m", minutes: 1, native: true, source_tf: null, max_lookback_days: 30, min_bars: 60 },
  { id: "5m", label: "5m", minutes: 5, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  { id: "10m", label: "10m", minutes: 10, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  { id: "15m", label: "15m", minutes: 15, native: true, source_tf: null, max_lookback_days: 90, min_bars: 60 },
  { id: "30m", label: "30m", minutes: 30, native: true, source_tf: null, max_lookback_days: 180, min_bars: 60 },
  { id: "1h", label: "1h", minutes: 60, native: true, source_tf: null, max_lookback_days: 365, min_bars: 60 },
  { id: "3h", label: "3h", minutes: 180, native: false, source_tf: "1h", max_lookback_days: 365, min_bars: 60 },
  { id: "4h", label: "4h", minutes: 240, native: false, source_tf: "1h", max_lookback_days: 365, min_bars: 60 },
  { id: "1D", label: "1D", minutes: 1440, native: true, source_tf: null, max_lookback_days: 730, min_bars: 60 },
  { id: "1W", label: "1W", minutes: 10080, native: true, source_tf: null, max_lookback_days: 1825, min_bars: 52 },
  { id: "1M", label: "1M", minutes: 43200, native: true, source_tf: null, max_lookback_days: 3650, min_bars: 24 },
];

export interface TimeframeSelectProps {
  timeframes: TFSpec[];
  value: string[];
  onChange: (value: string[]) => void;
}

const TF_MIN_WIDTH = { wide: 136, narrow: 120 };
const TF_MAX_WIDTH = { wide: 210, narrow: 140 };

export function TimeframeSelect(props: TimeframeSelectProps) {
  const narrow = usePatternsNarrow();
  const source = () => (props.timeframes.length > 0 ? props.timeframes : FALLBACK_TIMEFRAMES);
  const selected = () => (props.value && props.value.length > 0 ? props.value : [DEFAULT_TIMEFRAME]);
  const ids = createMemo(() => source().map((tf) => tf.id));
  const ordered = () => ids().filter((id) => selected().includes(id));
  const labels = createMemo(() => new Map(source().map((tf) => [tf.id, tf.label || tf.id])));
  const summary = () =>
    ordered().length <= 2
      ? ordered().map((id) => labels().get(id) ?? id).join(",")
      : String(ordered().length);

  const toggle = (id: string) => {
    const current = selected();
    const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
    if (next.length === 0) return;
    props.onChange(ids().filter((item) => next.includes(item)));
  };

  return (
    <Menu closeOnItemClick={false} data-testid="patterns-timeframe-menu">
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
        <Box className="max-h-[320px] min-w-[170px] overflow-y-auto py-[2px]">
          <For each={source()}>
            {(tf) => {
              const checked = () => selected().includes(tf.id);
              return (
                <Box
                  data-testid={`patterns-timeframe-option-${tf.id}`}
                  onClick={() => toggle(tf.id)}
                  className="flex cursor-pointer items-center gap-1 px-1 py-[2px] transition-colors hover:bg-fin-surface-alt"
                >
                  <Checkbox
                    size="xs"
                    checked={checked()}
                    onChange={() => toggle(tf.id)}
                    onClick={(event) => event.stopPropagation()}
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
