import type { DockPage, DockPanelContext, DockPanelSpec } from "../../components/dock/types";
import {
  CASCADE_STEP,
  FIT_PADDING,
  clampToCanvas,
  geometryOf,
  parseLayout,
  placementForNewWindow,
  serializeLayout,
  type CanvasSize,
  type Rect,
} from "../../components/window/layout";
import {
  getPanelSpec,
  WINDOW_PANELS,
  WINDOW_PANEL_TYPES,
} from "../../components/window/panelRegistry";
import type { WindowLayout, WindowState } from "../../components/window/types";
import { homeMarketDescriptor, type HomeMarket } from "@/config/homeMarket";
import { isRecord } from "@/utils/isRecord";

/** Group labels come from the panel's source page, not from a HOME-specific id. */
export const PAGE_LABEL: Record<DockPage, string> = {
  patterns: "PATTERNS",
  screener: "SCREENER",
  sector: "SECTOR",
  report: "REPORT",
};

export const PAGE_ORDER: DockPage[] = ["patterns", "screener", "sector", "report"];

/** One stable, non-editable context. Panels read fixed defaults or their own fallback. */
export const HOME_PANEL_CONTEXT: DockPanelContext = {
  symbol: "NIFTY",
  market: "india",
  timeframe: "1m",
};

/**
 * The live per-market context. Symbol and market come from the one Home
 * descriptor (never restated here); `market` is the API vocabulary
 * (`india`/`america`) because panels like sector rotation key off it.
 */
export function homePanelContextFor(market: HomeMarket): DockPanelContext {
  const descriptor = homeMarketDescriptor(market);
  return {
    symbol: descriptor.defaultSymbol,
    market: descriptor.apiMarket,
    timeframe: "1m",
  };
}

/**
 * The desk supplies context itself, so no panel may declare a requirement that
 * would have to be typed into the app chrome. Ids stay aligned with the window
 * registry because the picker and the window manager both consume this list.
 */
export const HOME_PANELS: DockPanelSpec[] = WINDOW_PANELS.map((spec) => ({
  ...spec,
  requires: [],
}));

export const HOME_WINDOW_SCOPE = "window.home";
/** USA desk scope. India keeps the legacy scope so saved layouts load byte-identical. */
export const HOME_USA_WINDOW_SCOPE = "window.home.usa";
export const HOME_WINDOW_VERSION = 1;

/** Saved-config scope for a market's desk; india is deliberately unchanged. */
export function homeWindowScopeFor(market: HomeMarket): string {
  return market === "usa" ? HOME_USA_WINDOW_SCOPE : HOME_WINDOW_SCOPE;
}
export const DEFAULT_LAYOUT_NAMES = ["Main", "Blank", "Macro"] as const;
const DEFAULT_CANVAS: CanvasSize = { w: 1280, h: 800 };

/**
 * A preset is geometry only: which registered panel goes in which grid cell.
 * Column widths and per-column row heights are fractions of the measured canvas,
 * so the same preset fills a laptop and a wide desk without a pixel literal.
 */
export interface PresetColumn {
  width: number;
  rows: number[];
}

export interface PresetCell {
  panel: string;
  column: number;
  row: number;
}

export interface HomePreset {
  id: string;
  label: string;
  /** Markets the preset is offered in; absent means every market. */
  markets?: HomeMarket[];
  columns: PresetColumn[];
  cells: PresetCell[];
}

const TWO_COLUMNS: PresetColumn[] = [
  { width: 0.58, rows: [1] },
  { width: 0.42, rows: [0.5, 0.5] },
];

/**
 * The radar carries the row list and its inline detail, so it gets the wide
 * column plus enough height for a detail row to open without scrolling the
 * whole pane away. Price and sector context stack beside it, news anchors the
 * bottom where a headline is readable at a glance.
 */
const MONITOR_COLUMNS: PresetColumn[] = [
  { width: 0.58, rows: [0.62, 0.38] },
  { width: 0.42, rows: [0.55, 0.45] },
];

/** Adding a desk is data: append an entry here, never touch the menu component. */
export const PRESETS: HomePreset[] = [
  {
    id: "trading",
    label: "Trading",
    columns: TWO_COLUMNS,
    cells: [
      { panel: "market.heatmap", column: 0, row: 0 },
      { panel: "options.chain", column: 1, row: 0 },
      { panel: "options.positioning", column: 1, row: 1 },
    ],
  },
  {
    id: "research",
    label: "Research",
    columns: TWO_COLUMNS,
    cells: [
      { panel: "patterns.results", column: 0, row: 0 },
      { panel: "sector.rotation", column: 1, row: 0 },
      { panel: "sector.correlation", column: 1, row: 1 },
    ],
  },
  {
    id: "macro",
    label: "Macro",
    columns: TWO_COLUMNS,
    cells: [
      { panel: "sector.heatmap", column: 0, row: 0 },
      { panel: "sector.table", column: 1, row: 0 },
      { panel: "news.feed", column: 1, row: 1 },
    ],
  },
  {
    id: "monitor",
    label: "Monitor",
    markets: ["india"],
    columns: MONITOR_COLUMNS,
    cells: [
      { panel: "catalyst.radar", column: 0, row: 0 },
      { panel: "market.heatmap", column: 0, row: 1 },
      { panel: "sector.heatmap", column: 1, row: 0 },
      { panel: "news.feed", column: 1, row: 1 },
    ],
  },
  {
    id: "usa-monitor",
    label: "USA Monitor",
    markets: ["usa"],
    columns: MONITOR_COLUMNS,
    cells: [
      { panel: "catalyst.radar", column: 0, row: 0 },
      { panel: "market.heatmap", column: 0, row: 1 },
      { panel: "sector.heatmap", column: 1, row: 0 },
      { panel: "sector.table", column: 1, row: 1 },
    ],
  },
  {
    id: "minimal",
    label: "Minimal",
    columns: [{ width: 1, rows: [1] }],
    cells: [{ panel: "market.heatmap", column: 0, row: 0 }],
  },
  // Swing routine = patterns trigger scan + rotation regime + setup board;
  // market.heatmap remains on Main/Minimal/Monitor and in the picker. Columns
  // stay 0.5/0.5: at 0.42 the patterns table's BO/DIR columns clipped mid-header.
  {
    id: "swing",
    label: "Swing",
    columns: [{ width: 0.5, rows: [1] }, { width: 0.5, rows: [0.5, 0.5] }],
    cells: [
      { panel: "patterns.results", column: 0, row: 0 },
      { panel: "sector.rotation", column: 1, row: 0 },
      { panel: "screener.setupboard", column: 1, row: 1 },
    ],
  },
  {
    id: "intraday",
    label: "Intraday",
    markets: ["india"],
    columns: [{ width: 0.5, rows: [0.6, 0.4] }, { width: 0.5, rows: [0.6, 0.4] }],
    cells: [
      { panel: "screener.intradayboard", column: 0, row: 0 },
      { panel: "sector.intradaytailwind", column: 0, row: 1 },
      { panel: "patterns.intraday", column: 1, row: 0 },
      { panel: "alerts.intraday", column: 1, row: 1 },
    ],
  },
];

/**
 * Two-column first-run desk. The chain keeps the first cascade slot so a
 * picker-added window still lands exactly one CASCADE_STEP to its right; the
 * heatmap takes the remaining width. Both use canvas fractions, so the seed
 * fills a 1280 and a 2560 canvas alike instead of two 420x260 cascade cards.
 */
const SEED_LEFT_FRACTION = 0.58;
const SEED_INSET = 8;

/**
 * The viewport is NOT the canvas: the app shell removes the sidebar and the
 * desk toolbar. Reading `window.innerWidth/innerHeight` here seeded oversized
 * windows that clipped at the right/bottom edges. With no measured canvas the
 * seed stays conservative; HomePage reseeds once when WindowManager reports
 * the real box.
 */
function seedCanvas(canvas?: CanvasSize): CanvasSize {
  return canvas ?? DEFAULT_CANVAS;
}

/** Guards the one-shot reseed so a saved layout is never overwritten by it. */
export function isDefaultHomeSeed(
  config: HomeWindowConfig,
  market: HomeMarket = "india",
): boolean {
  const reference = JSON.stringify(serializeHomeConfig(defaultHomeConfig(undefined, market)));
  return JSON.stringify(serializeHomeConfig(config)) === reference;
}

function seedRects(canvas: CanvasSize): { heatmap: Rect; options: Rect } {
  const w = Math.max(0, Number.isFinite(canvas.w) ? canvas.w : DEFAULT_CANVAS.w);
  const h = Math.max(0, Number.isFinite(canvas.h) ? canvas.h : DEFAULT_CANVAS.h);
  const x = FIT_PADDING + CASCADE_STEP;
  const y = SEED_INSET;
  const height = Math.max(1, h - SEED_INSET * 2);
  const gutter = Math.max(SEED_INSET, Math.round(w * 0.012));
  const leftRect = clampToCanvas(
    { x, y, w: Math.max(1, Math.round(w * SEED_LEFT_FRACTION)), h: height },
    { w, h },
  );
  const rightX = leftRect.x + leftRect.w + gutter;
  const rightRect = clampToCanvas(
    { x: rightX, y, w: Math.max(1, w - rightX - SEED_INSET), h: height },
    { w, h },
  );
  return { heatmap: rightRect, options: leftRect };
}

function seedWindow(
  type: string,
  ordinal: number,
  rect: Rect,
  z: number,
): WindowState {
  const spec = HOME_PANELS.find((candidate) => candidate.id === type);
  return {
    id: `${type}-${ordinal}`,
    type,
    title: spec?.title ?? type,
    ...rect,
    z,
    minimized: false,
    maximized: false,
  };
}

export interface HomeWindowConfig {
  layouts: WindowLayout[];
  active: string;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (!isRecord(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
};

/**
 * A settings bag crosses an untrusted boundary (saved config is editable and
 * may come from an older build). Keep only JSON scalars, arrays and plain
 * objects; strip functions, symbols, bigints, NaN/Infinity, Dates, Sets, Maps,
 * class instances and `undefined`. Depth/key/byte budgets bound a broken bag.
 * What is stripped is never written back — the unit tests name every case.
 */
const SETTINGS_MAX_BYTES = 2048;
const SETTINGS_MAX_DEPTH = 6;
const SETTINGS_MAX_KEYS = 48;

function jsonSafe(value: unknown, depth: number): unknown {
  if (depth > SETTINGS_MAX_DEPTH) return undefined;
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined;
  if (Array.isArray(value)) {
    return value
      .slice(0, SETTINGS_MAX_KEYS)
      .map((item) => jsonSafe(item, depth + 1))
      .filter((item) => item !== undefined);
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    let kept = 0;
    for (const key of Object.keys(value)) {
      if (kept >= SETTINGS_MAX_KEYS) break;
      const safe = jsonSafe(value[key], depth + 1);
      if (safe !== undefined) {
        out[key] = safe;
        kept += 1;
      }
    }
    return out;
  }
  return undefined;
}

export function sanitizeSettingsBag(raw: unknown): Record<string, unknown> | undefined {
  const safe = jsonSafe(raw, 0);
  if (!isPlainObject(safe)) return undefined;
  try {
    return JSON.stringify(safe).length <= SETTINGS_MAX_BYTES ? safe : undefined;
  } catch {
    return undefined;
  }
}

const slug = (name: string): string =>
  name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * Picker ids are deterministic so a layout can be reasoned about in tests.
 * Placement searches past the windows already on the desk (see
 * `placementForNewWindow`): a reopened panel must not cascade over a
 * neighbour and cover its header. Callers that know the desk pass `existing`;
 * without it the historic cascade slot is used unchanged.
 */
export function createWindowFor(
  type: string,
  ordinal: number,
  canvas: CanvasSize = DEFAULT_CANVAS,
  maxZ = 0,
  existing: readonly WindowState[] = [],
): WindowState | null {
  const spec = HOME_PANELS.find((candidate) => candidate.id === type);
  if (!spec) return null;
  return {
    id: `${type}-${ordinal}`,
    type,
    title: spec.title,
    ...placementForNewWindow(existing.map((w) => geometryOf(w, canvas)), canvas, ordinal - 1),
    z: maxZ + 1,
  };
}

/** First visit is a populated Main desk, not an empty canvas or a dead end. */
export function defaultHomeConfig(
  canvas?: CanvasSize,
  market: HomeMarket = "india",
): HomeWindowConfig {
  const { heatmap, options } = seedRects(seedCanvas(canvas));
  return {
    layouts: [
      {
        name: DEFAULT_LAYOUT_NAMES[0],
        // Seed with real, self-contained panels at a deliberate two-column
        // geometry. A cascade belongs to the picker (added windows), not here:
        // two 420x260 cards at cascade offsets overlapped and left 90% of the
        // canvas empty on first load. USA has no options chain or market-aware
        // news feed, so a fresh USA desk seeds the USA Monitor preset instead.
        windows:
          market === "usa"
            ? presetWindows(
                PRESETS.find((preset) => preset.id === "usa-monitor")!,
                seedCanvas(canvas),
              )
            : [
                seedWindow("market.heatmap", 1, heatmap, 1),
                seedWindow("options.chain", 2, options, 2),
              ],
      },
      { name: DEFAULT_LAYOUT_NAMES[1], windows: [] },
      { name: DEFAULT_LAYOUT_NAMES[2], windows: [] },
    ],
    active: DEFAULT_LAYOUT_NAMES[0],
  };
}

/**
 * Saved state is untrusted: a layout pointing at a removed panel degrades to a
 * window-less workspace, rects are clamped by `parseLayout`, duplicate names and
 * an unknown active tab are discarded. Never throws.
 */
export function normalizeHomeConfig(
  raw: unknown,
  canvas: CanvasSize = DEFAULT_CANVAS,
): HomeWindowConfig | null {
  let data: unknown = raw;
  if (typeof data === "string") {
    try {
      data = JSON.parse(data);
    } catch {
      return null;
    }
  }
  if (!isRecord(data) || !Array.isArray(data.layouts) || data.layouts.length === 0) return null;

  const layouts: WindowLayout[] = [];
  const names = new Set<string>();
  for (const entry of data.layouts) {
    if (!isRecord(entry)) continue;
    const fallbackName = `Screen ${layouts.length + 1}`;
    const name = typeof entry.name === "string" && entry.name.trim().length > 0
      ? entry.name.trim()
      : fallbackName;
    if (names.has(name)) continue;
    names.add(name);
    // `parseLayout` owns geometry only; capture the panel-owned bag by window
    // id first (first wins, matching parseLayout's duplicate-id rule) and put
    // it back after the generic parser has clamped the rects.
    const bags = new Map<string, Record<string, unknown>>();
    const rawWindows = Array.isArray(entry.windows) ? entry.windows : [];
    for (const raw of rawWindows) {
      if (!isRecord(raw) || typeof raw.id !== "string" || bags.has(raw.id)) continue;
      const bag = sanitizeSettingsBag(raw.settings);
      if (bag) bags.set(raw.id, bag);
    }
    const parsed = parseLayout({ windows: entry.windows, name }, WINDOW_PANEL_TYPES, canvas);
    const windows = (parsed?.windows ?? []).map((win) => {
      const bag = bags.get(win.id);
      return bag ? { ...win, settings: bag } : win;
    });
    layouts.push({ name, windows });
  }
  if (layouts.length === 0) return null;

  const active = typeof data.active === "string" && layouts.some((l) => l.name === data.active)
    ? data.active
    : layouts[0].name ?? DEFAULT_LAYOUT_NAMES[0];
  return { layouts, active };
}

export function serializeHomeConfig(config: HomeWindowConfig): Record<string, unknown> {
  return {
    v: HOME_WINDOW_VERSION,
    active: config.active,
    layouts: config.layouts.map((layout) => {
      const wire = JSON.parse(serializeLayout(layout)) as {
        windows: Record<string, unknown>[];
        [key: string]: unknown;
      };
      // serializeLayout writes geometry only; re-inject each panel's sanitized
      // bag in window order (serializeLayout never filters windows).
      wire.windows = wire.windows.map((entry, index) => {
        const bag = sanitizeSettingsBag(layout.windows[index]?.settings);
        return bag ? { ...entry, settings: bag } : entry;
      });
      return wire;
    }),
  };
}

export function nextScreenName(layouts: WindowLayout[]): string {
  let ordinal = layouts.length + 1;
  const taken = new Set(layouts.map((layout) => slug(layout.name ?? "")));
  while (taken.has(slug(`Screen ${ordinal}`))) ordinal += 1;
  return `Screen ${ordinal}`;
}

const finite = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

/** Proportional split with a gutter; rounding slack goes to the last cell. */
function splitSpan(total: number, weights: readonly number[], gutter: number): number[] {
  const usable = Math.max(0, total - gutter * Math.max(0, weights.length - 1));
  const sum = weights.reduce((acc, weight) => acc + Math.max(0, finite(weight)), 0);
  if (sum <= 0 || weights.length === 0) return weights.map(() => 0);
  const sizes = weights.map((weight) => Math.round((usable * Math.max(0, finite(weight))) / sum));
  const head = sizes.slice(0, -1).reduce((acc, size) => acc + size, 0);
  sizes[sizes.length - 1] = Math.max(0, usable - head);
  return sizes;
}

/**
 * The whole `base` / `base N` family counts as taken, not just `base` itself:
 * with Swing 2..7 still around (the plain Swing tab deleted), reusing "Swing"
 * reads as a duplicate of the numbering the user already sees. The next name
 * is therefore always past the highest family member, base counting as N=1.
 */
export function presetTabName(label: string, layouts: WindowLayout[]): string {
  const base = slug(label) ? label : "Preset";
  const baseSlug = slug(base);
  const family = new RegExp(`^${baseSlug}(?:-(\\d+))?$`);
  let maxN = 0;
  for (const layout of layouts) {
    const match = family.exec(slug(layout.name ?? ""));
    if (!match) continue;
    maxN = Math.max(maxN, match[1] === undefined ? 1 : Number.parseInt(match[1], 10));
  }
  return maxN === 0 ? base : `${base} ${maxN + 1}`;
}

/**
 * Resolve a preset into windows against the live canvas. Every rect comes from
 * the grid split (canvas fractions + gutter), so cells cannot overlap and never
 * leave the canvas. Titles come from the panel registry — presets own no labels.
 */
export function presetWindows(preset: HomePreset, canvas: CanvasSize): WindowState[] {
  const w = Math.max(0, finite(canvas.w, DEFAULT_CANVAS.w));
  const h = Math.max(0, finite(canvas.h, DEFAULT_CANVAS.h));
  const gutter = Math.max(SEED_INSET, Math.round(w * 0.012));
  const innerW = Math.max(0, w - FIT_PADDING * 2);
  const innerH = Math.max(0, h - FIT_PADDING * 2);

  const widths = splitSpan(innerW, preset.columns.map((column) => column.width), gutter);
  let cursorX = FIT_PADDING;
  const grid: Rect[][] = preset.columns.map((column, columnIndex) => {
    const heights = splitSpan(innerH, column.rows, gutter);
    let y = FIT_PADDING;
    const rows = heights.map((height) => {
      const rect: Rect = { x: cursorX, y, w: widths[columnIndex] ?? 0, h: height };
      y += height + gutter;
      return rect;
    });
    cursorX += (widths[columnIndex] ?? 0) + gutter;
    return rows;
  });

  return preset.cells.flatMap((cell, ordinal) => {
    const rect = grid[cell.column]?.[cell.row];
    if (!rect) return [];
    const spec = getPanelSpec(cell.panel);
    return [{
      id: `${cell.panel}-${ordinal + 1}`,
      type: cell.panel,
      title: spec?.title ?? cell.panel,
      ...clampToCanvas({ x: rect.x, y: rect.y, w: rect.w, h: rect.h }, { w, h }),
      z: ordinal + 1,
      minimized: false,
      maximized: false,
    }];
  });
}

/**
 * Apply a preset to a NEW tab and switch to it. Overwriting the current tab
 * would destroy a saved desk with no way back — switching tabs is the undo, so
 * the old tab (and every other tab) stays byte-identical. Unknown panel types
 * are removed by the same normalizer that guards persisted layouts.
 */
export function applyPreset(
  config: HomeWindowConfig,
  preset: HomePreset | undefined,
  canvas: CanvasSize = DEFAULT_CANVAS,
): HomeWindowConfig {
  if (!preset) return config;
  const name = presetTabName(preset.label, config.layouts);
  const draft: HomeWindowConfig = {
    layouts: [
      ...config.layouts.map((layout) => ({
        ...layout,
        windows: layout.windows.map((window) => ({ ...window })),
      })),
      { name, windows: presetWindows(preset, canvas) },
    ],
    active: name,
  };
  return normalizeHomeConfig(serializeHomeConfig(draft), canvas) ?? draft;
}

/**
 * Remove one layout tab (preset/QA residue tabs otherwise persist forever).
 * Pure and non-mutating: surviving layouts pass through untouched, settings
 * bags included. Removing the active tab falls back to the previous layout
 * (the first layout when the first tab was active). The last remaining tab
 * and unknown names are a no-op — a desk always keeps at least one layout,
 * enforced here rather than only in the chrome.
 */
export function removeLayoutTab(
  config: HomeWindowConfig,
  name: string,
): HomeWindowConfig {
  const index = config.layouts.findIndex((layout) => layout.name === name);
  if (index === -1 || config.layouts.length <= 1) return config;
  const layouts = config.layouts.filter((_, layoutIndex) => layoutIndex !== index);
  const fallback = layouts[index - 1]?.name ?? layouts[0]?.name ?? config.active;
  return {
    layouts,
    active: config.active === name ? fallback : config.active,
  };
}
