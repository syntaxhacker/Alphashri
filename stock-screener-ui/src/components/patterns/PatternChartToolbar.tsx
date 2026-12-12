import type { JSX } from "solid-js";
import { createEffect, createSignal, onCleanup, Show } from "solid-js";
import { Box, Loader, Text, TextInput, ToolbarRow } from "@/ui";
import type { TFSpec } from "@/types/chartPatterns";
import { ChartTimeframeSelect } from "./ChartTimeframeSelect";

export interface PatternChartToolbarProps {
  title: JSX.Element;
  titleTestId?: string;
  titleSize?: "sm" | "md";
  leading?: JSX.Element;
  timeframe?: string | null;
  timeframes?: TFSpec[];
  onTimeframeChange?: (timeframe: string) => void;
  loading?: boolean;
  asOf?: string | null;
  fromDate?: string | null;
  onAsOfChange?: (asOf: string | null, fromDate: string | null) => void;
  /** Allow the row to wrap onto a second line (default true). Docked hosts pass false. */
  wrap?: boolean;
}

/**
 * Control row shared by the fullscreen modal and the `/chart/:symbol` page:
 * title, timeframe selector, as-of replay inputs and a loading spinner.
 * Hosts that must not offer replay editing (the docked rail) simply omit
 * `onAsOfChange` and pass `wrap={false}` for a single title+timeframe row.
 *
 * Extracted verbatim from `PatternFullscreenView` so both surfaces stay
 * byte-identical; the `patterns-fullscreen-*` test ids are part of the frozen
 * frontend contract (see `chart_patterns/CONTRACT.md` §6) and are kept.
 */
export function PatternChartToolbar(props: PatternChartToolbarProps) {
  const titleSize = () => props.titleSize ?? "sm";

  // Drafts are local so a partial/cleared datetime never reaches the parent
  // mid-edit: `datetime-local` fires onChange for every keystroke, and an empty
  // segment is indistinguishable from "clear the filter" until commit.
  const [fromDraft, setFromDraft] = createSignal(props.fromDate ?? "");
  const [asOfDraft, setAsOfDraft] = createSignal(props.asOf ?? "");
  let lastCommitted = `${props.asOf ?? ""}\u0000${props.fromDate ?? ""}`;
  let commitTimer: ReturnType<typeof setTimeout> | null = null;

  createEffect(() => {
    const from = props.fromDate ?? "";
    const asOf = props.asOf ?? "";
    setFromDraft(from);
    setAsOfDraft(asOf);
    lastCommitted = `${asOf}\u0000${from}`;
  });

  const timestamp = (value: string): number | null => {
    if (value === "") return null;
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  };
  const orderInvalidFor = (fromValue: string, asOfValue: string): boolean => {
    const from = timestamp(fromValue);
    const asOf = timestamp(asOfValue);
    return from != null && asOf != null && from > asOf;
  };
  const orderInvalid = () => orderInvalidFor(fromDraft(), asOfDraft());
  const clearTimer = () => {
    if (commitTimer !== null) {
      clearTimeout(commitTimer);
      commitTimer = null;
    }
  };
  const commit = (fromValue: string, asOfValue: string): boolean => {
    if (fromValue !== "" && timestamp(fromValue) == null) return false;
    if (asOfValue !== "" && timestamp(asOfValue) == null) return false;
    if (orderInvalidFor(fromValue, asOfValue)) return false;
    const from = fromValue === "" ? null : fromValue;
    const asOf = asOfValue === "" ? null : asOfValue;
    const signature = `${asOf ?? ""}\u0000${from ?? ""}`;
    if (signature === lastCommitted) return true;
    lastCommitted = signature;
    props.onAsOfChange?.(asOf, from);
    return true;
  };
  const handleInput = (field: "from" | "asOf", raw: string) => {
    clearTimer();
    if (field === "from") setFromDraft(raw);
    else setAsOfDraft(raw);
    // A cleared segment waits for blur/Enter; a timer firing mid-edit would
    // commit `null` while the user is still replacing the value.
    if (raw === "" || timestamp(raw) == null) return;
    if (orderInvalid()) return;
    commitTimer = setTimeout(() => {
      commitTimer = null;
      commit(fromDraft(), asOfDraft());
    }, 300);
  };
  const handleCommit = () => {
    clearTimer();
    commit(fromDraft(), asOfDraft());
  };
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    handleCommit();
  };
  onCleanup(clearTimer);

  return (
    <ToolbarRow
      gap={8}
      wrap={props.wrap ?? true}
      data-testid="patterns-chart-toolbar"
      className="min-w-0"
    >
      {props.leading}
      <Text size={titleSize()} fw={titleSize() === "md" ? 700 : 600} truncate data-testid={props.titleTestId}>
        {props.title}
      </Text>
      <Show when={props.onTimeframeChange && props.timeframe != null}>
        <Box data-testid="patterns-fullscreen-timeframe">
          <ChartTimeframeSelect
            timeframes={props.timeframes ?? []}
            value={props.timeframe!}
            onChange={props.onTimeframeChange!}
          />
        </Box>
      </Show>
      <Show when={props.onAsOfChange}>
        <ToolbarRow gap={8} data-testid="patterns-fullscreen-asof-controls">
          <Box className="flex flex-col gap-1">
            <Text size="xs" c="dimmed">
              From
            </Text>
            <TextInput
              type="datetime-local"
              aria-label="From"
              value={fromDraft()}
              onChange={(v) => handleInput("from", v ? String(v) : "")}
              onBlur={handleCommit}
              onKeyDown={handleKeyDown}
              size="sm"
              w={190}
              data-testid="patterns-fullscreen-asof-from"
            />
          </Box>
          <Box className="flex flex-col gap-1">
            <Text size="xs" c="dimmed">
              As of
            </Text>
            <TextInput
              type="datetime-local"
              aria-label="As of"
              value={asOfDraft()}
              onChange={(v) => handleInput("asOf", v ? String(v) : "")}
              onBlur={handleCommit}
              onKeyDown={handleKeyDown}
              size="sm"
              w={190}
              data-testid="patterns-fullscreen-asof-to"
            />
          </Box>
          <Show when={orderInvalid()}>
            <Text
              size="xs"
              c="dimmed"
              data-testid="patterns-fullscreen-asof-hint"
              className="text-ui-micro"
            >
              From must be on or before the As of date
            </Text>
          </Show>
        </ToolbarRow>
      </Show>
      <Show when={props.loading}>
        <Loader size="xs" data-testid="patterns-fullscreen-loading" />
      </Show>
    </ToolbarRow>
  );
}
