import { For, Show } from "solid-js";
import { Box, Text } from "@/ui";
import type { InternalStockMover } from "./sectorUtils";
import { formatSectorPercentage } from "./sectorUtils";
import { getPnLTextColor } from "../../utils/ui-helpers";
import { MONO } from "@/ui/palette";
import { SymbolLink } from "../common/SymbolLink";
import { useSymbolDock } from "../common/symbolDockContext";

function pct(value: number): string {
  return formatSectorPercentage(value, 2, false);
}

const GRID_COLS = "grid grid-cols-[minmax(0,1fr)_44px_44px_52px] items-center gap-0.5 min-h-[18px] px-0.5 border-b border-fin-border";
const NUM_CELL = { "font-family": MONO, "font-variant-numeric": "tabular-nums" } as const;

export interface IntervalMoversTableProps {
  movers: InternalStockMover[];
  market?: string;
  onSymbolClick?: (symbol: string) => void;
}

export function IntervalMoversTable(props: IntervalMoversTableProps) {
  const movers = () => props.movers ?? [];
  const dock = useSymbolDock();
  const openSymbol = (symbol: string) =>
    props.onSymbolClick
      ? props.onSymbolClick(symbol)
      : dock.open(symbol, "chart", props.market);

  return (
    <Show
      when={movers().length > 0}
      fallback={
        <Box
          data-testid="interval-movers-empty"
          role="status"
          className="flex flex-col items-center justify-center gap-0.5 p-2"
        >
          <Text size="xs" c="dimmed" ta="center">
            First poll establishes the baseline.
          </Text>
          <Text className="text-ui-micro text-fin-text-muted">
            1-minute movers appear on the next refresh.
          </Text>
        </Box>
      }
    >
      <Box data-testid="interval-movers-table" className="flex flex-col">
        <Box className={GRID_COLS}>
          <For each={["Stock", "Prev", "Now", "Δ"]}>
            {(label, index) => (
              <Text
                c="dimmed"
                className="text-ui-micro font-bold tracking-[0.3px]"
                style={{ "text-align": index() === 0 ? "left" : "right" }}
              >
                {label}
              </Text>
            )}
          </For>
        </Box>
        <For each={movers()}>
          {(mover) => (
            <Box className="grid grid-cols-[minmax(0,1fr)_44px_44px_52px] items-center gap-0.5 min-h-5 px-0.5 border-b border-fin-border">
              <SymbolLink
                symbol={mover.symbol}
                inAppText
                tvLink={false}
                showChart={false}
                showOptions={false}
                size="xs"
                weight={600}
                testId={`interval-mover-${mover.symbol}`}
                onTextClick={(sym) => openSymbol(sym)}
                className="min-w-0 flex-1"
              />
              <Text c="dimmed" ta="right" className="text-ui-micro font-mono tabular-nums" style={NUM_CELL}>
                {pct(mover.prev_change)}
              </Text>
              <Text ta="right" className="text-ui-micro font-mono tabular-nums" style={NUM_CELL}>
                {pct(mover.change)}
              </Text>
              <Text
                c={getPnLTextColor(Number(mover.delta.toFixed(2)))}
                fw={700}
                ta="right"
                className="text-ui-micro font-mono tabular-nums"
                style={NUM_CELL}
              >
                {mover.delta > 0 ? "+" : ""}
                {pct(mover.delta)}
              </Text>
            </Box>
          )}
        </For>
      </Box>
    </Show>
  );
}
