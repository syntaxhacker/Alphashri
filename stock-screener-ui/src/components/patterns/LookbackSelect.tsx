import { Select, Text, Tooltip, typeSize } from "@/ui";
import { LOOKBACK_OPTIONS } from "@/config/patterns";
import { usePatternsNarrow } from "./narrowLayout";

/** Re-exported so existing imports from this module keep working. */
export { LOOKBACK_OPTIONS };

export interface LookbackSelectProps {
  value: number | null;
  onChange: (value: number | null) => void;
}

export function LookbackSelect(props: LookbackSelectProps) {
  const narrow = usePatternsNarrow();
  const data = [
    { value: "auto", label: "Auto" },
    ...LOOKBACK_OPTIONS.map((n) => ({ value: String(n), label: String(n) })),
  ];
  // Keep the full BARS label on phones: the toolbar gives it a real cell in
  // the scan row rather than letting the control collapse to an unidentifiable
  // "B".
  return (
    <Tooltip label="Bars of history the detector reads before forming a pattern (Auto = preset default)">
      <Select
        data={data}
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