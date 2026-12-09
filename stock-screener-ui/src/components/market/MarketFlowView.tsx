/**
 * Market → Vis "Money flow" (redesigned).
 */
import { For, Show, createMemo } from "solid-js";
import { Box, Text, ToolbarRow } from "@/ui";
import {
  VIZ_BG,
  VIZ_DOWN,
  VIZ_GRID,
  VIZ_MUTED,
  VIZ_PANEL,
  VIZ_TEXT,
  VIZ_UP,
} from "@/ui/palette";
import { CURRENCIES, type CurrencyCode } from "@/config/currency";
import type { SectorFlowAggregateRow } from "./marketTreemap";
import type { VisRenderProps } from "./MarketMapView";
import { VIS_EMPTY_CLASS } from "./vis/VisFrame";
import { formatSignedPct, isFiniteNumber as finite } from "./vis/visScale";

export const UNCLASSIFIED_SECTOR = "Unclassified";

export interface SectorFlowGroup {
  sector: string;
  /** Aggregate member count when the backend ships one; never recomputed. */
  members: number | null;
  turnover: number;
  signedTurnover: number;
  change: number | null;
  advances: number;
  declines: number;
  missingTurnover: number;
}

const numOr = (value: number | null | undefined, fallback: number | null): number | null =>
  finite(value) ? value : fallback;

/**
 * Presentation mapping of the backend's universe-level `sector_flow`
 * aggregates (pre-gate: a filtered view still shows the whole-market flow).
 * No row is ever re-aggregated on the client; absent aggregates yield no
 * groups, which the view renders as its empty state.
 */
export function sectorFlowFromAggregates(
  rows: readonly SectorFlowAggregateRow[] | null | undefined,
): SectorFlowGroup[] {
  const result: SectorFlowGroup[] = [];
  for (const row of rows ?? []) {
    if (!row || typeof row !== "object") continue;
    const rawSector = typeof row.sector === "string" ? row.sector.trim() : "";
    result.push({
      sector: rawSector || UNCLASSIFIED_SECTOR,
      members: numOr(row.members ?? row.stock_count, null),
      turnover: numOr(row.turnover, 0) ?? 0,
      signedTurnover: numOr(row.signed_turnover, 0) ?? 0,
      change: numOr(row.median_change, null),
      advances: numOr(row.advances, 0) ?? 0,
      declines: numOr(row.declines, 0) ?? 0,
      missingTurnover: numOr(row.missing ?? row.missing_turnover, 0) ?? 0,
    });
  }
  return result.sort((a, b) => b.turnover - a.turnover || a.sector.localeCompare(b.sector));
}

export function flowExtent(groups: readonly SectorFlowGroup[]): number {
  let max = 0.5;
  for (const group of groups) {
    if (group.change !== null) max = Math.max(max, Math.abs(group.change));
  }
  return max;
}

export function formatAmount(value: number, currency: CurrencyCode = "INR", signed = false): string {
  const spec = CURRENCIES[currency];
  const rounded = Math.abs(value) < 0.5 ? 0 : value;
  const number = new Intl.NumberFormat(spec.grouping, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(Math.abs(rounded));
  const sign = signed ? (rounded > 0 ? "+" : rounded < 0 ? "-" : "") : rounded < 0 ? "-" : "";
  return `${sign}${spec.symbol}${number}`;
}

export function flowSentence(group: SectorFlowGroup, currency: CurrencyCode): string {
  const word = group.signedTurnover >= 0 ? "inflow" : "outflow";
  return (
    `${group.sector} · turnover ${formatAmount(group.turnover, currency)} · ` +
    `signed turnover (proxy) ${formatAmount(group.signedTurnover, currency, true)} (${word}) · ` +
    `median change ${formatSignedPct(group.change)}` +
    (group.members !== null ? ` · ${group.members} members` : "") +
    ` · ${group.advances} advances / ${group.declines} declines` +
    (group.missingTurnover > 0 ? ` · ${group.missingTurnover} missing turnover` : "")
  );
}

const CSS = `
.mf-flow { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
.mf-summary { display: grid; grid-template-columns: 1fr; gap: 8px; min-width: 0; }
@media (min-width: 480px) { .mf-summary { grid-template-columns: repeat(2, minmax(0, 1fr)); } }
@media (min-width: 640px) { .mf-summary { grid-template-columns: repeat(4, minmax(0, 1fr)); } }
.mf-stat { min-width: 0; padding: 8px; border-radius: 6px; background: ${VIZ_PANEL}; }
.mf-stat-label { font-size: 12px; color: ${VIZ_MUTED}; white-space: normal; word-break: break-word; }
.mf-stat-value { font-size: 14px; font-weight: 700; color: ${VIZ_TEXT}; font-family: monospace; }
.mf-bars { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.mf-bar-row { display: grid; grid-template-columns: minmax(90px, 1.1fr) minmax(0, 2fr) auto; gap: 8px; align-items: center; min-width: 0; }
@media (max-width: 639px) { .mf-bar-row { grid-template-columns: minmax(84px, 1fr) minmax(0, 1.6fr) auto; gap: 8px; } }
.mf-bar-name { font-size: 12px; color: ${VIZ_TEXT}; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mf-bar-track { position: relative; height: 16px; min-width: 0; background: ${VIZ_GRID}; border-radius: 4px; overflow: hidden; }
.mf-bar-pos { position: absolute; left: 50%; top: 0; bottom: 0; background: ${VIZ_UP}; border-radius: 0 4px 4px 0; }
.mf-bar-neg { position: absolute; right: 50%; top: 0; bottom: 0; background: ${VIZ_DOWN}; border-radius: 4px 0 0 4px; }
.mf-bar-mid { position: absolute; left: 50%; top: 0; bottom: 0; width: 1px; background: ${VIZ_MUTED}; }
.mf-bar-meta { font-size: 12px; color: ${VIZ_MUTED}; white-space: nowrap; font-family: monospace; text-align: right; }
.mf-lists { display: grid; grid-template-columns: 1fr; gap: 12px; min-width: 0; }
@media (min-width: 900px) { .mf-lists { grid-template-columns: 1fr 1fr; } }
.mf-list { min-width: 0; }
.mf-list-title { font-size: 12px; font-weight: 700; color: ${VIZ_TEXT}; margin-bottom: 4px; }
.mf-list-item { display: flex; justify-content: space-between; gap: 8px; font-size: 12px; color: ${VIZ_MUTED}; padding: 2px 0; min-width: 0; }
.mf-list-item span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.mf-empty { padding: 24px; text-align: center; color: ${VIZ_MUTED}; }
`;

export function MarketFlowView(props: VisRenderProps) {
  const currency = (): CurrencyCode => props.currency ?? "INR";
  // Universe-level aggregates only — the filtered rows are never re-aggregated.
  const groups = createMemo(() => sectorFlowFromAggregates(props.aggregates?.sector_flow));

  const totalSigned = createMemo(() => groups().reduce((s, g) => s + g.signedTurnover, 0));
  const inflowCount = createMemo(() => groups().filter((g) => g.signedTurnover > 0).length);
  const outflowCount = createMemo(() => groups().filter((g) => g.signedTurnover < 0).length);
  const sectorCoverage = createMemo(() => groups().length);
  const stockCount = createMemo(() =>
    groups().reduce<number | null>((s, g) => (g.members === null || s === null ? null : s + g.members), 0),
  );

  const maxAbsSigned = createMemo(() =>
    Math.max(1, ...groups().map((g) => Math.abs(g.signedTurnover))),
  );

  const sortedBars = createMemo(() =>
    [...groups()].sort((a, b) => b.signedTurnover - a.signedTurnover || a.sector.localeCompare(b.sector)),
  );

  const topInflows = createMemo(() =>
    [...groups()].filter((g) => g.signedTurnover > 0).sort((a, b) => b.signedTurnover - a.signedTurnover).slice(0, 5),
  );
  const topOutflows = createMemo(() =>
    [...groups()].filter((g) => g.signedTurnover < 0).sort((a, b) => a.signedTurnover - b.signedTurnover).slice(0, 5),
  );

  const tooltip = (g: SectorFlowGroup) =>
    `${g.sector}: signed turnover ${formatAmount(g.signedTurnover, currency(), true)} (proxy); median change ${formatSignedPct(g.change)}; ${g.advances} advances / ${g.declines} declines; ${g.missingTurnover} missing turnover`;

  return (
    <Box
      className="market-flow-view flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden"
      style={{ "background-color": VIZ_BG, color: VIZ_TEXT }}
      data-testid="market-flow-view"
    >
      <style data-testid="market-flow-css">{CSS}</style>

      <ToolbarRow gap={8} wrap={false} clip className="h-10 flex-shrink-0 border-b px-2" style={{ "border-color": VIZ_GRID }} data-testid="market-flow-toolbar">
        <Text span size="xs" fw={600} c={VIZ_TEXT} className="whitespace-nowrap shrink-0">
          Money flow
        </Text>
        <Box className="flex-1 min-w-0" />
        <Text span size="xs" c={VIZ_MUTED} className="whitespace-nowrap shrink-0 font-mono tabular-nums" data-testid="market-flow-count">
          {groups().length} sectors{stockCount() !== null ? ` · ${stockCount()} stocks` : ""}
        </Text>
      </ToolbarRow>

      <Show
        when={groups().length > 0}
        fallback={
          <Box className={VIS_EMPTY_CLASS} data-testid="market-flow-empty">
            <Text span size="sm" c={VIZ_MUTED}>
              No sector data in the current filter.
            </Text>
          </Box>
        }
      >
        <Box className="mf-flow flex-1 min-w-0 min-h-0 p-3 overflow-y-auto" data-testid="market-flow-layout">
          <Box className="mf-summary" data-testid="market-flow-summary">
            <Box className="mf-stat" data-testid="market-flow-total-signed">
              <Text span className="mf-stat-label">Total signed turnover (proxy)</Text>
              <Text span className="mf-stat-value">{formatAmount(totalSigned(), currency(), true)}</Text>
            </Box>
            <Box className="mf-stat" data-testid="market-flow-inflow-count">
              <Text span className="mf-stat-label">Inflow sectors</Text>
              <Text span className="mf-stat-value">{inflowCount()}</Text>
            </Box>
            <Box className="mf-stat" data-testid="market-flow-outflow-count">
              <Text span className="mf-stat-label">Outflow sectors</Text>
              <Text span className="mf-stat-value">{outflowCount()}</Text>
            </Box>
            <Box className="mf-stat" data-testid="market-flow-sector-coverage">
              <Text span className="mf-stat-label">Sector coverage</Text>
              <Text span className="mf-stat-value">{sectorCoverage()}</Text>
            </Box>
          </Box>

          <Box className="mf-bars" data-testid="market-flow-bars" role="list" aria-label="Sector diverging flow">
            <For each={sortedBars()}>
              {(group, index) => {
                const pct = Math.abs(group.signedTurnover) / maxAbsSigned();
                const isInflow = group.signedTurnover >= 0;
                return (
                  <Box
                    className="mf-bar-row"
                    data-testid={`market-flow-bar-${index()}`}
                    data-sector={group.sector}
                    role="listitem"
                    tabindex="0"
                    aria-label={tooltip(group)}
                    title={tooltip(group)}
                  >
                    <Text span className="mf-bar-name" data-testid={`market-flow-bar-name-${index()}`}>
                      {group.sector}
                    </Text>
                    <Box className="mf-bar-track" data-testid={`market-flow-bar-track-${index()}`}>
                      <Show when={isInflow}>
                        <Box className="mf-bar-pos" style={{ width: `${(pct * 50).toFixed(2)}%` }} />
                      </Show>
                      <Show when={!isInflow}>
                        <Box className="mf-bar-neg" style={{ width: `${(pct * 50).toFixed(2)}%` }} />
                      </Show>
                      <Box className="mf-bar-mid" />
                    </Box>
                    <Text span className="mf-bar-meta" data-testid={`market-flow-bar-meta-${index()}`}>
                      {formatAmount(group.signedTurnover, currency(), true)} · {formatSignedPct(group.change)}{group.members !== null ? ` · ${group.members}` : ""}
                    </Text>
                  </Box>
                );
              }}
            </For>
          </Box>

          <Box className="mf-lists" data-testid="market-flow-lists">
            <Box className="mf-list" data-testid="market-flow-top-inflows">
              <Text span className="mf-list-title">Top 5 inflows</Text>
              <For each={topInflows()}>
                {(group, index) => (
                  <Box className="mf-list-item" data-testid={`market-flow-top-inflow-${index()}`}>
                    <span>{group.sector}</span>
                    <span>{formatAmount(group.signedTurnover, currency(), true)} · {formatSignedPct(group.change)}{group.members !== null ? ` · ${group.members} stocks` : ""}</span>
                  </Box>
                )}
              </For>
            </Box>
            <Box className="mf-list" data-testid="market-flow-top-outflows">
              <Text span className="mf-list-title">Top 5 outflows</Text>
              <For each={topOutflows()}>
                {(group, index) => (
                  <Box className="mf-list-item" data-testid={`market-flow-top-outflow-${index()}`}>
                    <span>{group.sector}</span>
                    <span>{formatAmount(group.signedTurnover, currency(), true)} · {formatSignedPct(group.change)}{group.members !== null ? ` · ${group.members} stocks` : ""}</span>
                  </Box>
                )}
              </For>
            </Box>
          </Box>
        </Box>
      </Show>
    </Box>
  );
}
