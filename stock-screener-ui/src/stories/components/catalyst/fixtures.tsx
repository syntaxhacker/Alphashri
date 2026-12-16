import type { JSX } from "solid-js";
import { Box, Stack, Text, UIProvider } from "@/ui";
import type { CatalystRowLike, CatalystSectorView } from "@/components/catalyst/catalystRows";

/** Dark provider frame: @/ui colour-scheme reads stay deterministic. */
export function Frame(props: { width?: number; height?: number; children: JSX.Element }): JSX.Element {
  return (
    <UIProvider forceColorScheme="dark">
      <Box
        style={{
          width: `${props.width ?? 880}px`,
          "max-width": "100%",
          "min-width": 0,
          ...(props.height != null ? { height: `${props.height}px`, "min-height": 0 } : {}),
          "overflow-x": "auto",
        }}
      >
        {props.children}
      </Box>
    </UIProvider>
  );
}

/**
 * Visible labelled section painted into the canvas. StoryFrame's DemoPanel /
 * Specimen no longer paint their title/label, so sections here always paint
 * their heading + note above the specimen.
 */
export function Section(props: {
  label: string;
  note?: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <Box
      style={{
        width: "100%",
        "max-width": "100%",
        "min-width": 0,
        border: "1px solid var(--color-fin-border)",
        "border-radius": "4px",
        background: "var(--color-fin-surface)",
        padding: "12px",
        "box-sizing": "border-box",
        "overflow-x": "auto",
      }}
    >
      <Stack gap="sm">
        <Stack gap="xs">
          <Text size="xs" fw={700} tt="uppercase" c="primary">{props.label}</Text>
          {props.note ? (
            <Text size="xs" c="dimmed" style={{ "line-height": 1.5 }}>{props.note}</Text>
          ) : null}
        </Stack>
        {props.children}
      </Stack>
    </Box>
  );
}

export const STORY_SECTOR: CatalystSectorView = {
  id: "auto",
  label: "NIFTY AUTO",
  change_pct: 3.75,
  breadth: { advancing: 12, declining: 3, total: 15 },
};

export const STORY_ROWS: CatalystRowLike[] = [
  {
    symbol: "MARUTI",
    name: "Maruti Suzuki",
    sector: "Auto",
    kind: "news",
    headline: "Investor meetings 17–19 Nov; stock near 52-week low",
    source: "Business Standard",
    source_url: "https://example.com/story",
    first_seen: "2026-11-19T10:31:00+05:30",
    event_at: "2026-11-19T09:15:00+05:30",
    state: "confirmed",
    score: "high",
    confidence: 0.82,
    move_pct: 6.5,
    rel_volume: 2.4,
    reasons: ["GST small-car demand", "Stock -25% YTD"],
    invalidates: ["Nifty Auto gives back >1.5%", "Breadth falls below 8/15"],
  },
  {
    symbol: "TCS",
    name: "Tata Consultancy Services",
    sector: "IT",
    kind: "event",
    headline: "Analyst day scheduled",
    source: "Mint",
    source_url: "https://example.com/tcs",
    first_seen: "2026-11-19T10:05:00+05:30",
    event_at: "2026-11-19T14:00:00+05:30",
    state: "scheduled",
    score: "medium",
    confidence: null,
    move_pct: null,
    rel_volume: null,
    reasons: ["Scheduled analyst day"],
    invalidates: [],
  },
  {
    symbol: "M&M",
    name: "Mahindra & Mahindra",
    sector: "Auto",
    kind: "news",
    headline: "Volume breakout cools after open",
    source: "ET Now",
    source_url: null,
    first_seen: "2026-11-19T09:48:00+05:30",
    event_at: null,
    state: "fading",
    score: "low",
    confidence: null,
    move_pct: -1.2,
    rel_volume: null,
    reasons: [],
    invalidates: [],
  },
];
