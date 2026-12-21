import { createMemo } from "solid-js";
import { Select, Text, Tooltip, typeSize } from "@/ui";
import { LOOKBACK_OPTIONS, lookbackOptionsForTimeframe } from "@/config/patterns";
import type { TFSpec } from "@/types/chartPatterns";
import { usePatternsNarrow } from "./narrowLayout";

/** Re-exported so existing imports from this module keep working. */
export { LOOKBACK_OPTIONS };

export interface LookbackSelectProps {
  value: number | null;
  onChange: (value: number | null) => void;
  /** Selected timeframe (id or catalog spec); options above its backend per-TF cap are hidden. Omitted = all options. */
  timeframe?: string | TFSpec | null;
  /** Server timeframe catalog, for resolving custom TF minutes. */
  timeframes?: TFSpec[];
}

export function LookbackSelect(props: LookbackSelectProps) {
  const narrow = usePatternsNarrow();
  // Reactive: the results toolbar swaps the timeframe without remounting the
  // control, so a one-shot ladder would keep the previous TF's options.
  const options = createMemo(() =>
    lookbackOptionsForTimeframe(props.timeframe ?? null, props.timeframes),
  );
  const data = createMemo(() => [
    { value: "auto", label: "Auto" },
    ...options().map((n) => ({ value: String(n), label: String(n) })),
  ]);
  // Keep the full BARS label on phones: the toolbar gives it a real cell in
  // the scan row rather than letting the control collapse to an unidentifiable
  // "B".
  return (
    <Tooltip label="Bars of history the detector reads before forming a pattern (Auto = preset default)">
      <Select
        data={data()}
        value={props.value == null ? "auto" : String(props.value)}
        onChange={(v) => {
          if (v == null || v === "" || v === "auto") {
            props.onChange(null);
            return;
          }
          const n = Number(v);
          if (Number.isFinite(n)) props.onChange(n);
        }}
        w={narrow() ? 108 : 122}
        size="xs"
        aria-label="Bars history"
        leftSection={
          <Text
            size="xs"
            c="dimmed"
            className="font-mono uppercase"
            style={{ "font-size": `${typeSize("micro")}px`, "letter-spacing": "0.06em" }}
          >
            Bars
          </Text>
        }
        data-testid="patterns-lookback-select"
        style={{ "flex-shrink": 0 }}
      />
    </Tooltip>
  );
}