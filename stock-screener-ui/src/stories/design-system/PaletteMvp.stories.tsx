import type { Meta, StoryObj } from "@storybook/html-vite";
import { createEffect, createSignal, onMount, type JSX } from "solid-js";
import { solidStory } from "@/stories/solidStory";
import {
  Alert,
  Badge,
  Box,
  Button,
  Checkbox,
  Divider,
  Flex,
  SegmentedControl,
  Stack,
  Switch,
  Text,
  TextInput,
} from "@/ui";
import { sp } from "@/ui/layout/spacing";
import {
  MVP_PALETTES,
  RADIX_AMBER_DARK,
  RADIX_BLUE_DARK,
  RADIX_GREEN_DARK,
  RADIX_IRIS_DARK,
  RADIX_RED_DARK,
  RADIX_SLATE_DARK,
  SLATE_MVP,
  mvpPaletteCssVars,
  mvpPaletteFields,
  type MvpPalette,
} from "@/ui/palette";
import { compositeOver, contrastRatio, pickTextColor } from "@/utils/contrast";
import { FamilyPage, SpecimenPanel } from "./FamilyLanding";

const meta: Meta = {
  title: "Design System/Foundations/Palette MVP",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "PROPOSAL ONLY — Storybook-only preview of scale-based palettes (Radix dark scales vendored in palette.ts). Proper design systems layer colour as primitive 12-step scales (each step has a job: 1-2 bg, 3-5 component states, 6-8 borders, 9-10 solids, 11-12 text) -> semantic roles -> component tokens; a hue's text colour (step 11), solid fill (step 9) and tinted container (step 3) are different values. Each family is a full scale set (neutrals + accent + semantics), selectable via the chips below or the global Palette MVP toolbar switch in .storybook/preview.ts; live app anchors are unchanged. Promotion path: swap the live anchors to the chosen family's role values, mirror in tailwind.css, delete the MVP namespaces.",
      },
    },
  },
};
export default meta;

type Story = StoryObj;
const m = SLATE_MVP;
type PaletteDef = MvpPalette;
const PALETTES: MvpPalette[] = MVP_PALETTES;

/**
 * Applies a family's variable map to an element. Components paint from
 * var(--color-fin-*) and the --ui-button/--ui-badge/--ui-alert tier, so
 * overriding those custom properties recolours real primitives without
 * touching any live token. The shared builder in palette.ts also drives
 * the global Storybook switch, so scoped and global scopes cannot drift.
 */
function applyPaletteVars(el: HTMLDivElement, p: PaletteDef): void {
  for (const [name, value] of Object.entries(mvpPaletteCssVars(p))) el.style.setProperty(name, value);
  el.style.background = "var(--color-fin-bg)";
  el.style.color = "var(--color-fin-text)";
}

/** Scoped wrapper whose palette follows the selected family, live. */
const ThemeScope = (props: { palette: PaletteDef; children: JSX.Element }) => {
  let host: HTMLDivElement | undefined;
  createEffect(() => {
    const def = props.palette;
    if (host) applyPaletteVars(host, def);
  });
  return (
    <div
      ref={(el) => {
        host = el;
        applyPaletteVars(el, props.palette);
      }}
      style={{
        padding: sp("md"),
        "border-radius": "6px",
        border: "1px solid var(--color-fin-border)",
      }}
    >
      {props.children}
    </div>
  );
};

/** Selector chip previewing its own family (surface, text, accent dot). */
const PaletteChip = (props: { def: PaletteDef; activeId: () => string; onSelect: () => void }) => (
  <button
    type="button"
    aria-pressed={props.activeId() === props.def.id}
    onClick={() => props.onSelect()}
    style={{
      background: props.def.gray[1],
      color: props.def.gray[11],
      border: `2px solid ${props.activeId() === props.def.id ? props.def.accent[10] : props.def.gray[5]}`,
      "border-radius": "6px",
      padding: "6px 10px",
      display: "inline-flex",
      "align-items": "center",
      gap: "8px",
      cursor: "pointer",
      "font-size": "12px",
    }}
  >
    <span
      style={{
        display: "inline-block",
        width: "10px",
        height: "10px",
        "border-radius": "50%",
        background: props.def.accent[8],
        "flex-shrink": "0",
      }}
    />
    {props.def.label}
  </button>
);

const FocusedButton = () => {
  let host: HTMLDivElement | undefined;
  onMount(() => host?.querySelector<HTMLButtonElement>("button")?.focus());
  return (
    <div ref={(el) => { host = el; }}>
      <Button size="sm" variant="outline">Focus ring</Button>
    </div>
  );
};

const ROWS = [
  { symbol: "RELIANCE", ltp: "2,940.00", day: "+1.20%", tc: "success" as const, gap: "+2.73%", score: "105", touched: "NO" },
  { symbol: "TCS", ltp: "4,120.05", day: "-0.50%", tc: "error" as const, gap: "+0.40%", score: "90", touched: "NO" },
  { symbol: "INFY", ltp: "1,850.08", day: "+0.90%", tc: "success" as const, gap: "0.00%", score: "115", touched: "YES" },
];

const CANDLE_HEIGHTS = [34, 52, 44, 66, 58, 74, 62, 84];

const BAR_HEIGHTS = [36, 58, 44, 80, 64, 92];
const BAR_TONES = [
  "var(--color-fin-positive)",
  "var(--color-fin-info)",
  "var(--color-fin-primary)",
  "var(--color-fin-positive)",
  "var(--color-fin-negative)",
  "var(--color-fin-primary)",
];

/** Heat tiles whose fills mix the active family's semantic hues over its surface. */
const HEAT_TILES: Array<{ label: string; tone: "positive" | "negative" | "neutral"; alpha: number }> = [
  { label: "+2.1%", tone: "positive", alpha: 100 },
  { label: "+0.9%", tone: "positive", alpha: 55 },
  { label: "−0.4%", tone: "negative", alpha: 55 },
  { label: "−2.4%", tone: "negative", alpha: 100 },
  { label: "+1.2%", tone: "positive", alpha: 75 },
  { label: "0.0%", tone: "neutral", alpha: 0 },
  { label: "+0.3%", tone: "positive", alpha: 35 },
  { label: "−1.1%", tone: "negative", alpha: 75 },
];

/** One terminal-flavoured specimen, rendered identically in both scopes. */
const Specimen = (props: { focusDemo?: boolean }) => {
  const [tf, setTf] = createSignal("1m");
  const [live, setLive] = createSignal(true);
  return (
    <Stack gap="md">
      <Flex gap="sm" align="center" justify="space-between" wrap="wrap">
        <Text size="xs" fw={700} tt="uppercase" c="primary" className="font-mono">NIFTY 50 · Index report</Text>
        <Badge size="xs" color="success">LIVE</Badge>
      </Flex>

      <Flex gap="sm" align="center" wrap="wrap">
        <Button size="sm">Refresh</Button>
        <Button size="sm" color="success">+ Long</Button>
        <Button size="sm" color="error">− Short</Button>
        <Button size="sm" variant="outline">Snapshot</Button>
        <Button size="sm" variant="light" color="info">Walls</Button>
        <Button size="sm" variant="subtle">More stats</Button>
        {props.focusDemo ? <FocusedButton /> : null}
      </Flex>

      <Box
        style={{
          background: "var(--color-fin-surface)",
          border: "1px solid var(--color-fin-border)",
          "border-radius": "6px",
          padding: sp("sm"),
        }}
      >
        <Flex gap="md" align="flex-end" justify="space-between" wrap="wrap">
          <Stack gap="xs">
            <Text size="xs" c="dimmed">Spot</Text>
            <Text size="lg" fw={600} className="font-mono">24,318.40</Text>
            <Text size="xs" c="success" className="font-mono">+186.25 (0.77%)</Text>
            <Text size="xs" c="error" className="font-mono">−0.50% TCS · −1.6% 5D</Text>
          </Stack>
          <Stack gap="xs" style={{ "flex-shrink": "0" }}>
            <Text size="xs" c="dimmed">Candles — one pair, both chart engines</Text>
            <Flex gap="xs" align="flex-end" style={{ height: "96px", "border-bottom": "1px solid var(--color-fin-border)" }}>
              {CANDLE_HEIGHTS.map((h, i) => (
                <div
                  style={{
                    width: "14px",
                    height: `${h}px`,
                    "border-radius": "2px",
                    background: i % 3 === 2 ? "var(--color-fin-negative)" : "var(--color-fin-positive)",
                  }}
                />
              ))}
            </Flex>
          </Stack>
        </Flex>
        <Divider style={{ margin: `${sp("sm")} 0` }} />
        <Stack gap="xs">
          {ROWS.map((row) => (
            <Flex gap="md" align="center" justify="space-between" wrap="wrap">
              <Text size="sm" fw={600} style={{ width: "110px" }}>{row.symbol}</Text>
              <Text size="sm" className="font-mono" style={{ width: "96px", "text-align": "right" }}>{row.ltp}</Text>
              <Text size="sm" c={row.tc} className="font-mono" style={{ width: "76px", "text-align": "right" }}>{row.day}</Text>
              <Text size="sm" className="font-mono" style={{ width: "76px", "text-align": "right" }}>{row.gap}</Text>
              <Badge size="xs" color="primary">{row.score}</Badge>
              <Badge size="xs" color={row.touched === "YES" ? "success" : "dimmed"}>{row.touched}</Badge>
            </Flex>
          ))}
        </Stack>
        <Divider style={{ margin: `${sp("sm")} 0` }} />
        <Flex gap="lg" align="flex-end" justify="space-between" wrap="wrap">
          <Stack gap="xs">
            <Text size="xs" c="dimmed">Series bars — positive / info / accent / negative</Text>
            <Flex gap="xs" align="flex-end" style={{ height: "96px", "border-bottom": "1px solid var(--color-fin-border)" }}>
              {BAR_HEIGHTS.map((h, i) => (
                <div style={{ width: "18px", height: `${h}px`, "border-radius": "2px", background: BAR_TONES[i] }} />
              ))}
            </Flex>
          </Stack>
          <Stack gap="xs">
            <Text size="xs" c="dimmed">Heatmap — semantic alpha over surface</Text>
            <Flex gap="xs" wrap="wrap" style={{ "max-width": "280px" }}>
              {HEAT_TILES.map((tile) => (
                <div
                  style={{
                    width: "64px",
                    height: "28px",
                    "border-radius": "4px",
                    display: "grid",
                    "place-items": "center",
                    background:
                      tile.tone === "neutral"
                        ? "var(--color-fin-surface-alt)"
                        : `color-mix(in srgb, var(--color-fin-${tile.tone}) ${tile.alpha}%, var(--color-fin-surface))`,
                    color: tile.alpha >= 75 ? "var(--color-fin-bg)" : "var(--color-fin-text)",
                  }}
                >
                  <Text size="xs" className="font-mono">{tile.label}</Text>
                </div>
              ))}
            </Flex>
          </Stack>
        </Flex>
      </Box>

      <Flex gap="sm" wrap="wrap" align="center">
        <Badge size="xs" color="primary" variant="filled">PRIMARY</Badge>
        <Badge size="xs" color="success" variant="filled">+2.1%</Badge>
        <Badge size="xs" color="error" variant="filled">−0.4%</Badge>
        <Badge size="xs" color="warning">WATCH</Badge>
        <Badge size="xs" color="info">CE WALL</Badge>
        <Badge size="xs" color="dimmed">IDLE</Badge>
      </Flex>

      <Stack gap="xs">
        <Alert color="success" title="MARKET OPEN" variant="light">Breadth advancing — 4 of 5 tracked indices up.</Alert>
        <Alert color="warning" title="SPARSE CHAIN" variant="light">Only 1 strike listed for this expiry; the ladder fills as expiry approaches.</Alert>
      </Stack>

      <Flex gap="md" align="flex-end" wrap="wrap">
        <TextInput size="sm" w={200} label="Symbol" defaultValue="NIFTY" />
        <SegmentedControl
          aria-label="Timeframe"
          value={tf()}
          onChange={(next) => setTf(next as string)}
          data={[
            { value: "1m", label: "1m" },
            { value: "5m", label: "5m" },
            { value: "15m", label: "15m" },
          ]}
        />
        <Switch label="Live quotes" checked={live()} onChange={setLive} />
        <Checkbox label="Include expired" defaultChecked />
      </Flex>
    </Stack>
  );
};

/** The proposal alone, on real primitives — pick a family, specimen recolours live. */
export const Slate: Story = {
  render: () =>
    solidStory(() => {
      const [paletteId, setPaletteId] = createSignal("purplemono");
      const def = (): PaletteDef => PALETTES.find((p) => p.id === paletteId()) ?? PALETTES[0];
      const fields = () => mvpPaletteFields(def());
      return (
        <FamilyPage width="980px" padding="0">
          <SpecimenPanel
            title="Choose a palette"
            note="Each chip previews its own family (surface + accent dot). Selecting one re-themes the specimen below live via scoped CSS variables; live app tokens are unchanged. The toolbar paintbrush switch (top right) applies a family to every story instead."
          >
            <Stack gap="sm">
              <Flex gap="sm" wrap="wrap">
                {PALETTES.map((p) => (
                  <PaletteChip def={p} activeId={paletteId} onSelect={() => setPaletteId(p.id)} />
                ))}
              </Flex>
              <Text size="xs" c="dimmed" className="font-mono">
                {`Active: ${def().label} · bg ${fields().bg} surface ${fields().surface} raised ${fields().surfaceAlt} border ${fields().border} text ${fields().text} muted ${fields().textMuted} accent ${fields().accent} + ${fields().positive} − ${fields().negative}`}
              </Text>
            </Stack>
          </SpecimenPanel>
          <ThemeScope palette={def()}>
            <Specimen focusDemo />
          </ThemeScope>
        </FamilyPage>
      );
    }),
};

/** Same specimen, current palette (top) vs slate proposal (bottom). */
export const CompareCurrentVsSlate: Story = {
  render: () =>
    solidStory(() => (
      <FamilyPage width="980px" padding="0">
        <Stack gap="sm">
          <Text size="xs" fw={700} tt="uppercase" c="dimmed">Current — amber on pure black</Text>
          <Specimen />
          <Text size="xs" fw={700} tt="uppercase" c="dimmed">Purple Mono — violet + white, grey negative, no amber</Text>
          <ThemeScope palette={PALETTES[0]}>
            <Specimen />
          </ThemeScope>
        </Stack>
      </FamilyPage>
    )),
};

/** Every family at once, same specimen — scroll and choose. */
export const AllPalettes: Story = {
  render: () =>
    solidStory(() => (
      <FamilyPage width="980px" padding="0">
        <Stack gap="md">
          {PALETTES.map((p) => (
            <Stack gap="xs">
              <Text size="xs" fw={700} tt="uppercase" c="dimmed">
                {`${p.label} · bg ${p.gray[0]} surface ${p.gray[1]} raised ${p.gray[2]} text ${p.gray[11]} muted ${p.gray[10]} accent ${p.accent[8]}`}
              </Text>
              <ThemeScope palette={p}>
                <Specimen />
              </ThemeScope>
            </Stack>
          ))}
        </Stack>
      </FamilyPage>
    )),
};

const SCALE_ROWS: Array<{ name: string; values: readonly string[] }> = [
  { name: "slate · neutral", values: RADIX_SLATE_DARK },
  { name: "iris · accent", values: RADIX_IRIS_DARK },
  { name: "green · positive", values: RADIX_GREEN_DARK },
  { name: "red · negative", values: RADIX_RED_DARK },
  { name: "amber · warning", values: RADIX_AMBER_DARK },
  { name: "blue · info", values: RADIX_BLUE_DARK },
];

const STEP_JOBS = [
  "1 app bg", "2 subtle bg", "3 component", "4 hover", "5 active", "6 border",
  "7 border+focus", "8 border strong", "9 solid", "10 solid hover", "11 text", "12 text strong",
];

/**
 * The primitive layer, shown the way Radix/Material present it: every hue is
 * a 12-step scale and each step has a job. Text uses step 11/12, fills use
 * step 9, tinted containers step 3, borders step 6-8 — never one hex for all.
 */
export const Scales: Story = {
  render: () =>
    solidStory(() => (
      <FamilyPage width="1100px" padding="0">
        <SpecimenPanel
          title="Primitive scales — dark"
          note="Vendored from @radix-ui/colors dark scales (palette.ts). Steps 1-2 backgrounds, 3-5 component states, 6-8 borders, 9-10 solids, 11-12 text. The live palette has single hexes per role; this is the layer it is missing."
        >
          <Stack gap="md">
            {SCALE_ROWS.map((row) => (
              <Stack gap="xs">
                <Text size="xs" fw={700} tt="uppercase" c="dimmed">{row.name}</Text>
                <Flex gap="xs">
                  {row.values.map((value, i) => (
                    <div style={{ flex: "1 1 0", "min-width": "0" }}>
                      <div
                        style={{
                          background: value,
                          height: "52px",
                          "border-radius": "4px",
                          border: "1px solid var(--color-fin-border)",
                          display: "grid",
                          "place-items": "center",
                          color: pickTextColor(value),
                          "font-family": "ui-monospace, monospace",
                          "font-size": "12px",
                        }}
                      >
                        {i + 1}
                      </div>
                      <Text size="xs" c="dimmed" className="font-mono" style={{ "font-size": "10px", display: "block", "margin-top": "2px", overflow: "hidden", "text-overflow": "ellipsis" }}>
                        {value}
                      </Text>
                    </div>
                  ))}
                </Flex>
              </Stack>
            ))}
            <Flex gap="xs" wrap="wrap">
              {STEP_JOBS.map((job) => (
                <Text size="xs" c="dimmed" className="font-mono" style={{ border: "1px solid var(--color-fin-border)", "border-radius": "4px", padding: "2px 6px" }}>
                  {job}
                </Text>
              ))}
            </Flex>
            <Divider />
            <Stack gap="xs">
              <Text size="xs" fw={700} tt="uppercase" c="dimmed">Semantic mapping used by the Slate scope</Text>
              <Text size="xs" c="dimmed">
                bg=slate1 · surface=slate2 · raised=slate3 · border=slate6 · control border=slate7 · text=slate12 · muted=slate11 ·
                accent text/focus=iris11 · solid fills=step9 · tinted containers=step3 · tint borders=step7 · status text=step10/11 ·
                primary button=white (slate12) with slate1 ink
              </Text>
            </Stack>
          </Stack>
        </SpecimenPanel>
      </FamilyPage>
    )),
};

const CONTRAST_PAIRS: Array<{ label: string; fg: string; bg: string; min: number }> = [
  { label: "text on bg", fg: m.text, bg: m.bg, min: 4.5 },
  { label: "text on surface", fg: m.text, bg: m.surface, min: 4.5 },
  { label: "text on surfaceAlt", fg: m.text, bg: m.surfaceAlt, min: 4.5 },
  { label: "textMuted on surface", fg: m.textMuted, bg: m.surface, min: 4.5 },
  { label: "textMuted on surfaceAlt", fg: m.textMuted, bg: m.surfaceAlt, min: 4.5 },
  { label: "positive on surface", fg: m.positive, bg: m.surface, min: 4.5 },
  { label: "positive on surfaceAlt", fg: m.positive, bg: m.surfaceAlt, min: 4.5 },
  { label: "negative on surface", fg: m.negative, bg: m.surface, min: 4.5 },
  { label: "negative on surfaceAlt", fg: m.negative, bg: m.surfaceAlt, min: 4.5 },
  { label: "accent (link) on surface", fg: m.accent, bg: m.surface, min: 4.5 },
  { label: "warning on surface", fg: m.warning, bg: m.surface, min: 4.5 },
  { label: "info on surface", fg: m.info, bg: m.surface, min: 4.5 },
  { label: "ink on primaryButton", fg: m.bg, bg: m.primaryButton, min: 4.5 },
  { label: "badge positive text on step-3 tint", fg: m.badgePositiveText, bg: RADIX_GREEN_DARK[2], min: 4.5 },
  { label: "badge negative text on step-3 tint", fg: m.badgeNegativeText, bg: RADIX_RED_DARK[2], min: 4.5 },
  { label: "badge primary text on step-3 tint", fg: m.badgePrimaryText, bg: RADIX_IRIS_DARK[2], min: 4.5 },
  { label: "accent focus graphic on surface", fg: m.accent, bg: m.surface, min: 3 },
  { label: "borderControl graphic on surfaceAlt", fg: compositeOver(m.textMuted, m.surfaceAlt, 0.65), bg: m.surfaceAlt, min: 3 },
];

/** Measured with the same WCAG helper the guard tests use. */
export const Contrast: Story = {
  render: () =>
    solidStory(() => (
      <FamilyPage width="860px" padding="0">
        <SpecimenPanel
          title="Slate MVP contrast pairs"
          note="AA text needs 4.5:1; meaningful graphics (focus ring, control border) need 3:1. Computed at render time from SLATE_MVP, not hand-written."
        >
          <Stack gap="xs">
            {CONTRAST_PAIRS.map((pair) => {
              const ratio = contrastRatio(pair.fg, pair.bg);
              const passes = ratio >= pair.min;
              return (
                <Flex gap="sm" align="center" wrap="wrap" style={{ padding: "6px 0", "border-bottom": `1px solid ${m.border}` }}>
                  <Box
                    className="text-ui-micro"
                    style={{
                      width: "36px",
                      height: "22px",
                      "flex-shrink": 0,
                      background: pair.bg,
                      color: pair.fg,
                      border: `1px solid ${m.border}`,
                      display: "grid",
                      "place-items": "center",
                    }}
                  >
                    Aa
                  </Box>
                  <Text size="xs" className="font-mono" style={{ flex: "1 1 240px", "min-width": "0" }}>{pair.label}</Text>
                  <Text size="xs" className="font-mono">{`${ratio.toFixed(2)}:1`}</Text>
                  <Text size="xs" c={passes ? "success" : "error"}>{`${passes ? "pass" : "FAIL"} ≥ ${pair.min}`}</Text>
                </Flex>
              );
            })}
          </Stack>
        </SpecimenPanel>
      </FamilyPage>
    )),
};
