import { createMemo, createSignal, For, Show } from "solid-js";
import { alpha, Box, Button, NumberInput, Select, Text, ToolbarRow } from "@/ui";
import { IconMinus, IconPlus } from "@/ui/icons";
import {
  OPTIONS_ACCENT,
  OPTIONS_BORDER,
  OPTIONS_CALL,
  OPTIONS_MUTED,
  OPTIONS_PROFIT,
  OPTIONS_PUT,
  OPTIONS_RAISED,
  OPTIONS_SELECT,
  OPTIONS_SURFACE,
  OPTIONS_TEXT,
} from "@/ui/palette";
import type { LegSide, OptionLeg, OptionRight } from "@/types/optionsWorkspace";
import { roundToStep, stepFor } from "../../PremiumTracker/strategies";
import { WorkspaceKicker } from "./WorkspaceKicker";
import { WorkspaceState } from "./WorkspaceState";

export interface LegEditorStore {
  updateLeg(id: string, patch: Partial<Omit<OptionLeg, "id">>): void;
  removeLeg(id: string): void;
  addLeg(leg: Omit<OptionLeg, "id">): void;
}

export interface LegEditorProps {
  store: LegEditorStore;
  legs: readonly OptionLeg[];
  symbol: string;
  expiry: string;
  spot?: number;
  strikes?: readonly number[];
  expiries?: readonly string[];
  lotSize?: number;
  /** Canonical selection from the host; an unknown id falls back to local selection. */
  selectedLegId?: string | null;
  onSelectLeg?: (id: string) => void;
  "data-testid"?: string;
  className?: string;
}

const SIDES: readonly { value: LegSide; label: string }[] = [
  { value: "buy", label: "Buy" },
  { value: "sell", label: "Sell" },
];
const RIGHTS: readonly OptionRight[] = ["C", "P"];

function netLabel(total: number | null): string {
  if (total == null) return "Net —";
  return total < 0
    ? `Net credit ₹${Math.abs(total).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
    : `Net debit ₹${total.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

export function LegEditor(props: LegEditorProps) {
  const testId = () => props["data-testid"] ?? "leg-editor";
  const [selectedId, setSelectedId] = createSignal<string | null>(props.legs[0]?.id ?? null);

  const effectiveId = createMemo(() => {
    const controlled = props.selectedLegId;
    const local = selectedId();
    return [controlled, local].find(
      (id) => id != null && props.legs.some((leg) => leg.id === id),
    ) ?? props.legs[0]?.id ?? null;
  });

  const selected = createMemo(() => props.legs.find((leg) => leg.id === effectiveId()) ?? null);

  function selectLeg(id: string) {
    setSelectedId(id);
    props.onSelectLeg?.(id);
  }

  const strikeOptions = createMemo(() => {
    const values = new Set<number>(props.strikes ?? []);
    const current = selected()?.strike;
    if (typeof current === "number") values.add(current);
    return [...values].sort((a, b) => a - b).map(String);
  });

  const expiryOptions = createMemo(() => {
    const values = new Set<string>(props.expiries ?? []);
    values.add(props.expiry);
    const current = selected()?.expiry;
    if (current) values.add(current);
    return [...values].sort();
  });

  const net = createMemo(() => {
    let total = 0;
    for (let i = 0; i < props.legs.length; i++) {
      const leg = props.legs[i];
      if (typeof leg.entryPrice !== "number" || !Number.isFinite(leg.entryPrice)) return null;
      total += (leg.side === "buy" ? 1 : -1) * leg.entryPrice * leg.qty * (leg.multiplier || 1);
    }
    return props.legs.length > 0 ? total : null;
  });

  function defaultStrike(): number {
    const strikes = props.strikes ?? [];
    if (strikes.length > 0) {
      const target = props.spot ?? strikes[0];
      return strikes.reduce((best, value) =>
        Math.abs(value - target) < Math.abs(best - target) ? value : best,
      );
    }
    return props.spot
      ? roundToStep(props.spot, stepFor(props.symbol === "BANKNIFTY" ? "BANKNIFTY" : "NIFTY"))
      : 0;
  }

  function patch(update: Partial<Omit<OptionLeg, "id">>) {
    const leg = selected();
    if (leg) props.store.updateLeg(leg.id, update);
  }

  /** A leg needs a real strike; with no chain strikes and no spot the ATM guess is 0. */
  const canAdd = () => defaultStrike() > 0;

  function addLeg() {
    if (!canAdd()) return;
    props.store.addLeg({
      symbol: props.symbol,
      expiry: props.expiry,
      strike: defaultStrike(),
      right: "C",
      side: "buy",
      qty: 1,
      multiplier: props.lotSize ?? 1,
    });
  }

  function duplicateLeg() {
    const leg = selected();
    if (!leg) return;
    props.store.addLeg({
      symbol: leg.symbol,
      expiry: leg.expiry,
      strike: leg.strike,
      right: leg.right,
      side: leg.side,
      qty: leg.qty,
      entryPrice: leg.entryPrice,
      multiplier: leg.multiplier,
    });
  }

  function removeLeg() {
    const leg = selected();
    if (!leg) return;
    props.store.removeLeg(leg.id);
    setSelectedId(null);
  }

  function stepQty(delta: number) {
    const leg = selected();
    if (!leg) return;
    props.store.updateLeg(leg.id, { qty: Math.max(1, leg.qty + delta) });
  }

  return (
    <Box
      data-testid={testId()}
      bg={OPTIONS_SURFACE}
      c={OPTIONS_TEXT}
      className="flex h-full min-h-0 w-full max-w-full flex-1 flex-col"
    >
      <ToolbarRow className="min-h-[30px] shrink-0 px-2 py-1" gap={8} clip>
        <WorkspaceKicker>Legs</WorkspaceKicker>
        <Text component="span" size="xs" c={OPTIONS_MUTED} className="font-mono tabular-nums">
          {props.legs.length}
        </Text>
        <Box className="ml-auto flex min-w-0 shrink-0 items-center gap-2">
          <Button
            size="sm"
            variant="subtle"
            data-testid="leg-add"
            disabled={!canAdd()}
            title={canAdd() ? undefined : "Load a chain or spot first"}
            aria-label="Add leg"
            onClick={() => addLeg()}
          >
            Add
          </Button>
          <Button
            size="sm"
            variant="subtle"
            data-testid="leg-duplicate"
            disabled={!selected()}
            onClick={() => duplicateLeg()}
          >
            Copy
          </Button>
          <Button
            size="sm"
            variant="subtle"
            data-testid="leg-remove"
            disabled={!selected()}
            onClick={() => removeLeg()}
          >
            Remove
          </Button>
        </Box>
      </ToolbarRow>

      <Box className="flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto">
      <Box className="flex min-w-0 shrink-0 flex-wrap gap-1 px-2 py-1">
        <For each={props.legs}>
          {(leg) => (
            <button
              type="button"
              data-testid={`leg-chip-${leg.id}`}
              data-side={leg.side}
              aria-pressed={selected()?.id === leg.id}
              onClick={() => selectLeg(leg.id)}
              className="inline-flex min-h-[30px] min-w-0 max-w-full items-center px-2 py-1 text-left"
              style={{
                color: OPTIONS_TEXT,
                "background-color": selected()?.id === leg.id
                  ? alpha(OPTIONS_SELECT, 0.14)
                  : OPTIONS_RAISED,
                "border-color": OPTIONS_BORDER,
                "border-bottom": `2px solid ${selected()?.id === leg.id ? OPTIONS_SELECT : OPTIONS_BORDER}`,
                // Side rail (graphic, not text): CALL for buy, PUT for sell — same
                // tokens OrderTicket uses for its BUY/SELL labels below.
                "border-left": `2px solid ${leg.side === "buy" ? OPTIONS_CALL : OPTIONS_PUT}`,
              }}
            >
              <Text component="span" size="xs" className="font-mono tabular-nums">
                {leg.side === "buy" ? "+" : "-"}
                {leg.qty}
                {leg.right} {leg.strike}
              </Text>
            </button>
          )}
        </For>
      </Box>

      <Show
        when={selected()}
        fallback={
          <Box className="my-auto flex min-h-0 flex-1 items-center justify-center px-2 py-1">
            <WorkspaceState kind="empty" message="No legs" actionLabel="Add leg" onAction={() => addLeg()} data-testid="leg-empty" />
          </Box>
        }
      >
        <Box className="flex min-w-0 flex-col gap-1.5 px-2 py-1">
          <ToolbarRow className="min-h-[34px]" gap={6} clip>
            <For each={SIDES}>
              {(option) => (
                <Button
                  size="md"
                  className="min-w-[54px]"
                  variant={selected()?.side === option.value ? "light" : "subtle"}
                  data-testid={`leg-side-${option.value}`}
                  aria-pressed={selected()?.side === option.value}
                  onClick={() => patch({ side: option.value })}
                  style={{
                    color: selected()?.side === option.value ? OPTIONS_ACCENT : OPTIONS_MUTED,
                  }}
                >
                  {option.label}
                </Button>
              )}
            </For>
            <For each={RIGHTS}>
              {(right) => (
                <Button
                  size="md"
                  className="min-w-[44px]"
                  variant={selected()?.right === right ? "light" : "subtle"}
                  data-testid={`leg-right-${right}`}
                  aria-pressed={selected()?.right === right}
                  onClick={() => patch({ right })}
                  style={{ color: selected()?.right === right ? OPTIONS_ACCENT : OPTIONS_MUTED }}
                >
                  {right}
                </Button>
              )}
            </For>
            <Text
              component="span"
              fw="semibold"
              size="md"
              c={net() == null ? OPTIONS_MUTED : net()! < 0 ? OPTIONS_PROFIT : OPTIONS_ACCENT}
              className="ml-auto font-mono tabular-nums text-ui-label"
              data-testid="leg-net"
            >
              {netLabel(net())}
            </Text>
          </ToolbarRow>

          <ToolbarRow className="min-h-[30px]" gap={8} clip>
            <Button
              size="sm"
              variant="subtle"
              data-testid="leg-qty-dec"
              aria-label="Decrease quantity"
              onClick={() => stepQty(-1)}
            >
              <IconMinus size={14} />
            </Button>
            <NumberInput
              size="sm"
              w={64}
              min={1}
              step={1}
              decimalScale={0}
              hideControls
              aria-label="Quantity"
              data-testid="leg-qty-input"
              value={selected()?.qty ?? 1}
              onChange={(value) => {
                const qty = typeof value === "number" ? value : Number(value);
                if (Number.isFinite(qty) && qty >= 1) patch({ qty: Math.floor(qty) });
              }}
            />
            <Button
              size="sm"
              variant="subtle"
              data-testid="leg-qty-inc"
              aria-label="Increase quantity"
              onClick={() => stepQty(1)}
            >
              <IconPlus size={14} />
            </Button>
            <Select
              size="sm"
              w={92}
              aria-label="Strike"
              data-testid="leg-strike"
              data={strikeOptions()}
              value={String(selected()?.strike ?? "")}
              onChange={(value) => {
                if (value != null && value !== "") patch({ strike: Number(value) });
              }}
            />
            <Select
              size="sm"
              w={116}
              aria-label="Expiry"
              data-testid="leg-expiry"
              data={expiryOptions()}
              value={selected()?.expiry ?? props.expiry}
              onChange={(value) => {
                if (value) patch({ expiry: value });
              }}
            />
          </ToolbarRow>

        </Box>
      </Show>
      </Box>
    </Box>
  );
}
