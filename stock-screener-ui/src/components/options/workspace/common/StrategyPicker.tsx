import { createEffect, createMemo, createSignal, For, Show } from "solid-js";
import { Box, Text, TextInput, ToolbarRow } from "@/ui";
import { OPTIONS_MUTED, OPTIONS_SURFACE, OPTIONS_TEXT } from "@/ui/palette";
import type { OptionLeg } from "@/types/optionsWorkspace";
import {
  buildPreset,
  STRATEGY_PRESETS,
  type ChainRow,
  type StrategyContext,
} from "@/utils/optionsStrategies";
import {
  BUY_STRATEGIES,
  SELL_STRATEGIES,
  roundToStep,
  stepFor,
  type StrategyTemplate,
} from "../../PremiumTracker/strategies";
import { WorkspaceKicker } from "./WorkspaceKicker";
import { WorkspaceState } from "./WorkspaceState";

type CanonicalLeg = Omit<OptionLeg, "id">;
type Tier = "single" | "spread" | "synthetic" | "volatility" | "templates";

const TIERS: readonly Tier[] = ["single", "spread", "synthetic", "volatility", "templates"];
const TIER_LABEL: Record<Tier, string> = {
  single: "Single leg",
  spread: "Spreads",
  synthetic: "Synthetic futures",
  volatility: "Volatility",
  templates: "Templates",
};

const DOCK_TIER: Record<string, Tier> = {
  long_call: "single",
  long_put: "single",
  short_put: "single",
  short_call: "single",
  bull_call_spread: "spread",
  bear_put_spread: "spread",
  bull_put_credit_spread: "spread",
  bear_call_credit_spread: "spread",
  long_synthetic_future: "synthetic",
  short_synthetic_future: "synthetic",
  short_straddle: "volatility",
  short_strangle: "volatility",
  iron_condor: "volatility",
  iron_butterfly: "volatility",
  long_straddle: "volatility",
};

interface BuildContext {
  symbol: string;
  expiry: string;
  spot: number;
  rows: readonly ChainRow[];
  lotSize: number;
}

interface TemplateEntry {
  id: string;
  name: string;
  tier: Tier;
  build: (ctx: BuildContext) => CanonicalLeg[] | null;
}

export interface StrategyPickerStore {
  applyPreset(input: { name: string; legs: CanonicalLeg[] }): void;
}

export interface StrategyPickerProps {
  store: StrategyPickerStore;
  symbol: string;
  expiry: string;
  spot: number;
  rows: readonly ChainRow[];
  lotSize: number;
  "data-testid"?: string;
  className?: string;
}

function toCanonical(leg: {
  type: "CE" | "PE";
  side: "buy" | "sell";
  strike: number;
  premium?: number;
  lots?: number;
}, ctx: BuildContext): CanonicalLeg {
  return {
    symbol: ctx.symbol,
    expiry: ctx.expiry,
    strike: leg.strike,
    right: leg.type === "CE" ? "C" : "P",
    side: leg.side,
    qty: leg.lots ?? 1,
    entryPrice: leg.premium,
    multiplier: ctx.lotSize,
  };
}

function dockBuilder(id: string): (ctx: BuildContext) => CanonicalLeg[] | null {
  return (ctx) => {
    const chain: StrategyContext = { spot: ctx.spot, rows: ctx.rows, lotSize: ctx.lotSize };
    const legs = buildPreset(id, chain);
    return legs ? legs.map((leg) => toCanonical(leg, ctx)) : null;
  };
}

function templateBuilder(template: StrategyTemplate): (ctx: BuildContext) => CanonicalLeg[] {
  return (ctx) => {
    const step = stepFor(ctx.symbol === "BANKNIFTY" ? "BANKNIFTY" : "NIFTY");
    const atm = roundToStep(ctx.spot, step);
    return template.build(atm, step).map((leg) => {
      // Templates carry no premium (entry: 0). Price each leg from the same
      // listed chain the preset builder uses, so MAX LOSS/BREAKEVEN are real
      // instead of ₹0 / +∞. A strike the chain does not quote stays unpriced.
      const row = ctx.rows.find((candidate) => candidate.strike === leg.strike);
      const quote = row ? (leg.optionType === "CE" ? row.ce : row.pe) : undefined;
      const chainPrice =
        typeof quote?.ltp === "number" && Number.isFinite(quote.ltp) && quote.ltp > 0
          ? quote.ltp
          : undefined;
      return {
        symbol: ctx.symbol,
        expiry: ctx.expiry,
        strike: leg.strike,
        right: leg.optionType === "CE" ? "C" : "P",
        side: leg.action === "BUY" ? "buy" : "sell",
        qty: leg.qty,
        entryPrice: chainPrice ?? (leg.entry || undefined),
        multiplier: ctx.lotSize,
      };
    });
  };
}

/**
 * Premium templates that the dock preset set does not already carry. Credit
 * spreads now have dock presets (2-step width), so their 1-step templates
 * are not duplicated here.
 */
const EXTRA_TIER: Record<string, Tier> = {
  "long-strangle": "volatility",
};

const CATALOG: readonly TemplateEntry[] = [
  ...STRATEGY_PRESETS.map((preset) => ({
    id: preset.id,
    name: preset.name,
    tier: DOCK_TIER[preset.id] ?? "single",
    build: dockBuilder(preset.id),
  })),
  ...[...BUY_STRATEGIES, ...SELL_STRATEGIES]
    .filter((template) => EXTRA_TIER[template.id] != null)
    .map((template) => ({
      id: template.id,
      name: template.name,
      tier: EXTRA_TIER[template.id],
      build: templateBuilder(template),
    })),
];

function legSummary(legs: readonly CanonicalLeg[] | null): string {
  if (!legs || legs.length === 0) return "—";
  return legs
    .map((leg) => `${leg.side === "buy" ? "+" : "-"}${leg.qty}${leg.right} ${leg.strike}`)
    .join(" · ");
}

export function StrategyPicker(props: StrategyPickerProps) {
  const testId = () => props["data-testid"] ?? "strategy-picker";
  const [query, setQuery] = createSignal("");
  const [collapsed, setCollapsed] = createSignal<ReadonlySet<Tier>>(new Set<Tier>());
  let listEl: HTMLDivElement | undefined;

  // A scrolled-down list must not orphan a spec line at the rail top after an
  // underlying switch: the catalogue restarts from the first tier.
  createEffect(() => {
    if (props.symbol && listEl) listEl.scrollTop = 0;
  });

  const matches = createMemo(() => {
    const q = query().trim().toLowerCase();
    if (!q) return CATALOG;
    return CATALOG.filter((entry) =>
      entry.name.toLowerCase().includes(q) || TIER_LABEL[entry.tier].toLowerCase().includes(q),
    );
  });

  const built = createMemo(() => {
    const ctx: BuildContext = {
      symbol: props.symbol,
      expiry: props.expiry,
      spot: props.spot,
      rows: props.rows,
      lotSize: props.lotSize,
    };
    const map = new Map<string, CanonicalLeg[] | null>();
    for (let i = 0; i < CATALOG.length; i++) {
      map.set(CATALOG[i].id, CATALOG[i].build(ctx));
    }
    return map;
  });

  const entriesFor = (tier: Tier) => matches().filter((entry) => entry.tier === tier);
  const isCollapsed = (tier: Tier) => query().trim() === "" && collapsed().has(tier);
  // One source for both the visible summary and the accessible name, so they
  // can never disagree (WCAG 2.5.3 label-in-name).
  const summaryFor = (id: string) => legSummary(built().get(id) ?? null);
  // No strikes available (chain absent) → no spec line at all, name only;
  // a "—" suffix reads as a broken preset, not as missing data.
  const visibleSummaryFor = (id: string): string => {
    if (props.rows.length === 0) return "";
    const summary = summaryFor(id);
    return summary === "—" ? "" : summary;
  };

  function toggleTier(tier: Tier) {
    setCollapsed((previous) => {
      const next = new Set(previous);
      if (next.has(tier)) next.delete(tier);
      else next.add(tier);
      return next;
    });
  }

  function apply(entry: TemplateEntry) {
    const legs = built().get(entry.id);
    if (!legs || legs.length === 0) return;
    props.store.applyPreset({ name: entry.name, legs });
  }

  return (
    <Box
      data-testid={testId()}
      bg={OPTIONS_SURFACE}
      c={OPTIONS_TEXT}
      className={`flex h-full min-h-0 w-full max-w-full flex-col ${props.className ?? ""}`}
    >
      <ToolbarRow className="min-h-[30px] shrink-0 px-2" gap={8}>
        <TextInput
          size="xs"
          value={query()}
          onChange={(value) => setQuery(value ?? "")}
          placeholder="Search"
          aria-label="Search strategies"
          data-testid="strategy-search"
          className="min-w-0 flex-1"
        />
      </ToolbarRow>
      <Box
        ref={(el: HTMLDivElement) => {
          listEl = el;
        }}
        data-testid="strategy-list-scroll"
        className="min-h-0 min-w-0 flex-1 overflow-y-auto px-1 pb-2"
        style={{
          // Bottom fade (inline, not utility-generated): a row straddling the
          // viewport boundary fades out instead of slicing hard at the edge.
          "mask-image": "linear-gradient(to bottom, black calc(100% - 24px), transparent)",
          "-webkit-mask-image": "linear-gradient(to bottom, black calc(100% - 24px), transparent)",
        }}
      >
        <Show when={matches().length === 0}>
          <WorkspaceState
            kind="empty"
            message={CATALOG.length === 0 ? "No strategies available" : "No matches"}
            actionLabel={CATALOG.length === 0 ? undefined : "Clear search"}
            onAction={CATALOG.length === 0 ? undefined : () => setQuery("")}
            data-testid="strategy-empty"
          />
        </Show>
        <For each={TIERS}>
          {(tier) => (
            <Show when={entriesFor(tier).length > 0}>
              <Box data-testid={`strategy-tier-${tier}`} className="min-w-0">
                <button
                  type="button"
                  data-testid={`strategy-tier-toggle-${tier}`}
                  aria-expanded={!isCollapsed(tier)}
                  onClick={() => toggleTier(tier)}
                  className="flex w-full min-w-0 items-center justify-between gap-2 px-1 py-1 text-left"
                  style={{ color: OPTIONS_MUTED }}
                >
                  <WorkspaceKicker>{TIER_LABEL[tier]}</WorkspaceKicker>
                  <Text component="span" size="xs" className="font-mono tabular-nums">
                    {entriesFor(tier).length}
                  </Text>
                </button>
                <Show when={!isCollapsed(tier)}>
                  <For each={entriesFor(tier)}>
                    {(entry) => (
                      <button
                        type="button"
                        data-testid={`strategy-${entry.id}`}
                        aria-label={
                          visibleSummaryFor(entry.id)
                            ? `Apply ${entry.name}: ${visibleSummaryFor(entry.id)}`
                            : `Apply ${entry.name}`
                        }
                        disabled={!built().get(entry.id)?.length}
                        onClick={() => apply(entry)}
                        className="flex w-full min-w-0 flex-col gap-1 px-1 py-1 text-left leading-tight enabled:hover:bg-[var(--ui-button-neutral-surface-alt)] disabled:opacity-[0.45]"
                        style={{ color: OPTIONS_TEXT }}
                      >
                        <Text
                          component="span"
                          size="xs"
                          fw="semibold"
                          data-testid={`strategy-name-${entry.id}`}
                          className="min-w-0 break-words"
                        >
                          {entry.name}
                        </Text>
                        <Show when={visibleSummaryFor(entry.id)}>
                          {(summary) => (
                            <Text
                              component="span"
                              size="xs"
                              c={OPTIONS_MUTED}
                              data-testid={`strategy-summary-${entry.id}`}
                              className="min-w-0 break-words text-right font-mono tabular-nums"
                            >
                              {summary()}
                            </Text>
                          )}
                        </Show>
                      </button>
                    )}
                  </For>
                </Show>
              </Box>
            </Show>
          )}
        </For>
      </Box>
    </Box>
  );
}
