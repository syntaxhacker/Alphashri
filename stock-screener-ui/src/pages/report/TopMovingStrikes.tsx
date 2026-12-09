import { For, Show, createMemo } from "solid-js";
import { Box, Text } from "@/ui";
import * as palette from "@/ui/palette";
import { formatNumberIN } from "@/utils/ui-helpers";
import { useNiftyReport } from "./ReportContext";
import { chainLeg } from "./chainTuple";
import { fmtFlowOi } from "./niftyFlowRead";

const WINDOW_MS = 5 * 60_000;
const TOP_N = 5;

interface StrikeMove {
  strike: number;
  ce: number | null;
  pe: number | null;
  rank: number;
}

function windowLabel(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return "0m";
  if (minutes < 1) return `${Math.max(1, Math.round(minutes * 60))}s`;
  return `${Math.round(minutes)}m`;
}

function legTone(value: number | null): string {
  if (value === null || value === 0) return palette.TEXT_MUTED;
  return value > 0 ? palette.POSITIVE : palette.NEGATIVE;
}

function LegCell(props: {
  testId: string;
  value: number | null;
  maxAbs: number;
}) {
  const pct = () => {
    if (props.value === null || props.maxAbs <= 0) return 0;
    return (Math.abs(props.value) / props.maxAbs) * 100;
  };
  return (
    <Box className="flex items-center gap-1 flex-1 min-w-0">
      <Text
        data-testid={props.testId}
        size="xs"
        fw={700}
        span
        className="shrink-0 whitespace-nowrap font-mono tabular-nums"
        style={{ color: legTone(props.value), "line-height": "1" }}
      >
        {props.value === null ? "—" : fmtFlowOi(props.value)}
      </Text>
      <span className="flex-1 min-w-0" aria-hidden>
        <span
          data-testid={`${props.testId}-bar`}
          style={{
            display: "inline-block",
            height: "6px",
            width: `${pct()}%`,
            "background-color":
              props.value === null
                ? palette.alpha(palette.TEXT_MUTED, 0.4)
                : palette.alpha(legTone(props.value), 0.6),
          }}
        />
      </span>
    </Box>
  );
}

/**
 * Top strikes by |ΔOI| over the last ~5 minutes of tape chains. CE/PE are
 * distinguished by column, colour encodes only the sign of each leg's ΔOI.
 * Renders nothing when fewer than two chain-bearing tape rows exist.
 */
export function TopMovingStrikes() {
  const store = useNiftyReport();

  const model = createMemo(() => {
    const raw = store.data?.tapeRows?.() ?? [];
    const rows = (raw ?? [])
      .filter(
        (r) =>
          r &&
          typeof r.t === "string" &&
          Number.isFinite(Date.parse(r.t)) &&
          r.chain &&
          typeof r.chain === "object" &&
          Object.keys(r.chain).length > 0,
      )
      .sort((a, b) => Date.parse(a.t) - Date.parse(b.t));
    if (rows.length < 2) return null;

    const latest = rows[rows.length - 1];
    const latestMs = Date.parse(latest.t);
    const targetMs = latestMs - WINDOW_MS;
    let base = rows[0];
    for (const row of rows) {
      if (Date.parse(row.t) <= targetMs) base = row;
    }
    if (base === latest) return null;

    const minutes = (latestMs - Date.parse(base.t)) / 60_000;
    const baseStrikes = new Set(
      Object.keys(base.chain ?? {})
        .map(Number)
        .filter((s) => Number.isFinite(s) && s > 0),
    );
    const moves: StrikeMove[] = [];
    for (const key of Object.keys(latest.chain ?? {})) {
      const strike = Number(key);
      if (!Number.isFinite(strike) || strike <= 0 || !baseStrikes.has(strike)) {
        continue;
      }
      const cur = chainLeg(latest.chain, strike);
      const prev = chainLeg(base.chain, strike);
      const ce =
        cur.ceOi !== null && prev.ceOi !== null ? cur.ceOi - prev.ceOi : null;
      const pe =
        cur.peOi !== null && prev.peOi !== null ? cur.peOi - prev.peOi : null;
      if (ce === null && pe === null) continue;
      moves.push({
        strike,
        ce,
        pe,
        rank: Math.max(Math.abs(ce ?? 0), Math.abs(pe ?? 0)),
      });
    }
    if (moves.length === 0) return null;
    moves.sort((a, b) => b.rank - a.rank || a.strike - b.strike);
    const top = moves.slice(0, TOP_N);
    return { top, maxAbs: top[0]?.rank ?? 0, label: windowLabel(minutes) };
  });

  return (
    <Show when={model()}>
      {(m) => (
        <Box
          data-testid="top-moving-strikes"
          className="flex flex-col gap-[2px] px-2 py-0.5 min-w-0 max-h-[128px] overflow-hidden"
          style={{
            "border-top": `1px solid ${palette.alpha(palette.BORDER, 0.6)}`,
          }}
        >
          <Text
            data-testid="top-moving-strikes-header"
            size="xs"
            fw={800}
            c="dimmed"
            span
            className="tracking-[0.06em] whitespace-nowrap"
            style={{ "line-height": "1" }}
          >
            {`TOP MOVING STRIKES · ${m().label} ΔOI`}
          </Text>
          <Box className="flex items-center gap-2 min-w-0" aria-hidden>
            <span className="w-[64px] shrink-0" />
            <Text size="xs" c="dimmed" span className="flex-1 min-w-0 whitespace-nowrap" style={{ "line-height": "1" }}>
              {`CE Δ${m().label}`}
            </Text>
            <Text size="xs" c="dimmed" span className="flex-1 min-w-0 whitespace-nowrap" style={{ "line-height": "1" }}>
              {`PE Δ${m().label}`}
            </Text>
          </Box>
          <For each={m().top}>
            {(move) => (
              <Box
                data-testid={`top-moving-strike-${move.strike}`}
                className="flex items-center gap-2 min-w-0"
              >
                <Text
                  size="sm"
                  fw={700}
                  span
                  className="w-[64px] shrink-0 whitespace-nowrap font-mono tabular-nums"
                  style={{ "line-height": "1" }}
                >
                  {formatNumberIN(move.strike)}
                </Text>
                <LegCell
                  testId={`top-moving-strike-${move.strike}-ce`}
                  value={move.ce}
                  maxAbs={m().maxAbs}
                />
                <LegCell
                  testId={`top-moving-strike-${move.strike}-pe`}
                  value={move.pe}
                  maxAbs={m().maxAbs}
                />
              </Box>
            )}
          </For>
        </Box>
      )}
    </Show>
  );
}
