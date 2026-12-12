import { createMemo, For } from "solid-js";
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
  /** Offer "All timeframes" (matrix view only; other views keep concrete TFs). */
  allowAll?: boolean;
}

const TF_MIN_WIDTH = { wide: 136, narrow: 120 };
const TF_MAX_WIDTH = { wide: 210, narrow: 140 };

export function TimeframeSelect(props: TimeframeSelectProps) {
  const narrow = usePatternsNarrow();
  const source = () => (props.timeframes.length > 0 ? props.timeframes : FALLBACK_TIMEFRAMES);
  const selected = () => (props.value && props.value.length > 0 ? props.value : [DEFAULT_TIMEFRAME]);
  const ids = createMemo(() => source().map((tf) => tf.id));
  const sentinelAll = () => !!props.allowAll && selected().includes(ALL_TIMEFRAMES_VALUE);
  const allActive = () =>
    !!props.allowAll &&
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
        ? ordered().map((id) => labels().get(id) ?? id).join(",")
        : String(ordered().length);

  const fallbackSingle = () =>
    ids().includes(DEFAULT_TIMEFRAME) ? DEFAULT_TIMEFRAME : (ids()[0] ?? DEFAULT_TIMEFRAME);

  const toggleAll = () => {
    props.onChange(allActive() ? [fallbackSingle()] : [ALL_TIMEFRAMES_VALUE]);
  };

  const toggle = (id: string) => {
    // A concrete pick while the sentinel is active exits All to just that TF.
    if (sentinelAll()) {
      props.onChange([id]);
      return;
    }
    const current = selected().filter((item) => item !== ALL_TIMEFRAMES_VALUE);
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
          {props.allowAll ? (
            <Box
              data-testid={`patterns-timeframe-option-${ALL_TIMEFRAMES_VALUE}`}
              onClick={toggleAll}
              className="flex cursor-pointer items-center gap-1 px-1 py-[2px] transition-colors hover:bg-fin-surface-alt"
            >
              <Checkbox
                size="xs"
                checked={allActive()}
                onChange={toggleAll}
                onClick={(event) => event.stopPropagation()}
              />
              <Text size="xs">All timeframes</Text>
            </Box>
          ) : null}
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
