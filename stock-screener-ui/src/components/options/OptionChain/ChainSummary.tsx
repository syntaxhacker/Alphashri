import { Text, RingProgress } from "@/ui";
import { Box } from "@/ui";
import { createMemo, Show } from "solid-js";
import { pcrTone } from "@/config/optionsMath";
import { CompactPanel, CompactStatGrid } from "../../common/compact";

interface ChainSummaryProps {
  strikeMatrix: Array<{ strike: number; ce: any; pe: any }>;
  spotPrice: number | null;
  selectedExpiry: string;
  summary?: any;
  /** Backend levels (call_walls/put_walls); absent on legacy payloads/panels. */
  levels?: ChainLevels | null;
}

export interface StrikeRow {
  strike: number;
  ce: any;
  pe: any;
}

export interface ChainWall {
  strike?: number | null;
}

export interface ChainLevels {
  call_walls?: ChainWall[] | null;
  put_walls?: ChainWall[] | null;
  call_wall?: ChainWall | null;
  put_wall?: ChainWall | null;
  max_pain?: ChainWall | number | null;
}

export interface Summary {
  /** Null from the backend when there is no CE OI — never a 0 sentinel. */
  pcr: number | null;
  max_pain: number | null;
  expected_move: { lower: number; upper: number; range: number } | null;
  total_ce_oi: number;
  total_pe_oi: number;
  atm_iv?: number | null;
  /** Some panels nest the backend levels object beside the summary fields. */
  levels?: ChainLevels | null;
}

const finiteOrNull = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

const wallStrike = (walls: ChainWall[] | null | undefined, singular: ChainWall | null | undefined): number | null =>
  finiteOrNull(walls?.[0]?.strike ?? singular?.strike);

// Legacy fallback only: the backend levels walls are near-spot ranked, so a
// global argmax-CE/PE-OI pick is a different strike. Used solely when the
// payload carries no levels object at all.
function argmaxStrike(strikeMatrix: StrikeRow[], side: "ce" | "pe"): number | null {
  let best: StrikeRow | null = null;
  let bestOi = 0;
  for (const row of strikeMatrix) {
    const oi = row[side]?.market_data?.oi ?? 0;
    if (oi > bestOi) {
      bestOi = oi;
      best = row;
    }
  }
  return best ? best.strike : null;
}

export function computeStats(
  strikeMatrix: StrikeRow[],
  summary: Summary | undefined,
  levels?: ChainLevels | null,
) {
  const lv = levels ?? summary?.levels ?? null;
  const summaryPain = finiteOrNull(summary?.max_pain);
  const levelsPainRaw = lv?.max_pain;
  const levelsPain =
    typeof levelsPainRaw === "number" ? finiteOrNull(levelsPainRaw) : finiteOrNull(levelsPainRaw?.strike);

  return {
    pcr: finiteOrNull(summary?.pcr),
    maxPain: summaryPain ?? levelsPain,
    expectedMove: summary?.expected_move ?? null,
    totalCE_OI: summary?.total_ce_oi ?? 0,
    totalPE_OI: summary?.total_pe_oi ?? 0,
    atmIv: finiteOrNull(summary?.atm_iv),
    resistanceStrike: lv
      ? wallStrike(lv.call_walls, lv.call_wall)
      : summary
        ? argmaxStrike(strikeMatrix, "ce")
        : null,
    supportStrike: lv
      ? wallStrike(lv.put_walls, lv.put_wall)
      : summary
        ? argmaxStrike(strikeMatrix, "pe")
        : null,
  };
}

export function computePcrColor(pcr: number | null | undefined): string {
  const tone = pcrTone(pcr);
  return tone === "bullish" ? "success" : tone === "bearish" ? "error" : "primary";
}

/** The bias label reads the same tone as the colour — one PCR, one verdict. */
export function pcrBiasLabel(pcr: number | null | undefined): string {
  if (pcr == null || !Number.isFinite(pcr)) return "—";
  const tone = pcrTone(pcr);
  return tone === "bullish" ? "Bullish bias" : tone === "bearish" ? "Bearish bias" : "Neutral";
}

export function ChainSummary(props: ChainSummaryProps) {
  const stats = createMemo(() => computeStats(props.strikeMatrix, props.summary, props.levels));

  const formatPcr = (value: number | null): string => (value == null ? "—" : value.toFixed(2));
  const pcrColor = () => computePcrColor(stats().pcr);
  const total = () => stats().totalCE_OI + stats().totalPE_OI || 1;
  const pcrTextClass = () =>
    pcrColor() === "success" ? "text-fin-positive" : pcrColor() === "error" ? "text-fin-negative" : "text-fin-primary";

  return (
    <Box className="flex justify-center w-full">
      <CompactStatGrid
        data-testid="chain-summary"
        // CompactStatGrid writes four inline columns; below the app's 900px
        // breakpoint one cell is too narrow for the ring and range text, so
        // the summary gets the whole row instead of being clipped.
        className="max-[899px]:!grid-cols-1"
      >
        <CompactPanel data-testid="chain-summary-compact-row">
          <Box className="flex items-center justify-center flex-wrap" style={{ "column-gap": "24px", "row-gap": "8px", width: "100%" }}>
            <Box className="flex items-center gap-[8px]" data-testid="options-chain-summary-pcr">
              <RingProgress
                size={44}
                thickness={5}
                roundCaps
                sections={
                  // A null PCR has no meaningful CE/PE split to draw.
                  stats().pcr != null && stats().totalCE_OI + stats().totalPE_OI > 0
                    ? [
                        { value: (stats().totalPE_OI / total()) * 100, color: "error" },
                        { value: (stats().totalCE_OI / total()) * 100, color: "success" },
                      ]
                    : []
                }
              />
              <Text size="sm" className="text-fin-text-muted" fw={600}>
                PCR
              </Text>
              <Text size="sm" fw={700} className={pcrTextClass()}>
                {formatPcr(stats().pcr)}
              </Text>
              <Show when={stats().pcr != null}>
                <Text size="sm" className={pcrTextClass()} fw={600}>
                  {pcrBiasLabel(stats().pcr)}
                </Text>
              </Show>
            </Box>

            <Text size="sm" className="text-fin-text-muted" aria-hidden="true">
              |
            </Text>

            <Box className="flex items-center gap-[8px]" data-testid="options-chain-summary-range">
              <Text size="sm" className="text-fin-text-muted" fw={600}>
                Range
              </Text>
              <Text size="sm" fw={700} className={stats().expectedMove ? "text-fin-primary" : "text-fin-text-muted"}>
                {stats().expectedMove
                  ? `${stats().expectedMove?.lower} - ${stats().expectedMove?.upper}`
                  : "Data pending"}
              </Text>
              <Box className="flex items-center gap-[8px]" data-testid="options-chain-support-resistance">
                <Text size="sm" fw={700} className="text-fin-negative">
                  RES {stats().resistanceStrike ?? "—"}
                </Text>
                <Text size="sm" fw={700} className="text-fin-positive">
                  SUP {stats().supportStrike ?? "—"}
                </Text>
              </Box>
            </Box>

            <Text size="sm" className="text-fin-text-muted" aria-hidden="true">
              |
            </Text>

            <Box className="flex items-center gap-[8px]" data-testid="options-chain-summary-max-pain">
              <Text size="sm" className="text-fin-text-muted" fw={600}>
                Max Pain
              </Text>
              <Text size="sm" fw={700} className="text-fin-warning">
                {stats().maxPain ?? "—"}
              </Text>
            </Box>
          </Box>
        </CompactPanel>
      </CompactStatGrid>
    </Box>
  );
}
