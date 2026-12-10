import { compositeOver } from "@/utils/contrast";
import { alpha as alphaImpl } from "./alpha";

// ============================================================
// SINGLE SOURCE OF TRUTH FOR ALL COLORS IN THE APP
// ------------------------------------------------------------
// Style: "Bloomberg terminal" — pure black canvas, amber chrome, mono data.
//   - Body #000000, panel #13161C, raised #1F242D, hairline #2C313B
//     A borderless panel has to read as a panel, so the surface ramp keeps a
//     perceptible step at each level, page → panel → raised, ≥1.15:1 luminance
//     between every adjacent pair; see SURFACES.
//   - Text #E8E8E8, muted #9B9B9B, dividers #6E6E6E
//   - Primary/CTA: amber #D9902A (panel headers, active tabs, selection, keys)
//   - Links/info: blue #4A8FD8
//   - Bullish #2FA36B / bearish #E5606A — tickers and deltas only
// Every other color in the app derives from here. Changing a raw anchor
// below re-themes the whole UI; never hardcode a hex outside this file.
// ============================================================

// ----- Raw anchors -----
export const PRIMARY = "#D9902A";        // amber chrome
export const POSITIVE_COLOR = "#2FA36B"; // bullish green
export const NEGATIVE_COLOR = "#E5606A"; // bearish red — raised for 4.5:1 text contrast on SURFACE / SURFACE_ALT (was #D94A55: 4.37 / 3.75)
export const TEXT_COLOR = "#E8E8E8";     // off-white
export const TEXT_MUTED_COLOR = "#9B9B9B";
export const BG_COLOR = "#000000";       // body / page
export const SURFACE_COLOR = "#13161C";  // panels / cards
export const SURFACE_ALT_COLOR = "#1F242D"; // raised: popovers, headers, active rows
export const BORDER_COLOR = "#2C313B";   // hairline borders

// ----- dark theme scales (high-contrast ramps) -----
export const SCALE_DARK = ["#E8E8E8","#C4C4C4","#9B9B9B","#6E6E6E","#525252","#3A3A3A","#2B2B2B","#1F1F1F","#141414","#000000"];
export const SCALE_GRAY = ["#E8E8E8","#C4C4C4","#9B9B9B","#6E6E6E","#525252","#3A3A3A","#2B2B2B","#1F1F1F","#141414","#000000"];
export const SCALE_BLUE = ["#E6EDF5","#C6D4E4","#A6BBD3","#86A0C1","#4A7FC1","#3F6CA6","#35598A","#2B466E","#213452","#172337"];
export const SCALE_CYAN = ["#E2EEF1","#B9D6DD","#90BEC9","#6AA6B4","#3B93AD","#337D92","#2B6777","#24525E","#1D3E47","#162B31"];
export const SCALE_GREEN = ["#E4F3EA","#B9DCC7","#8CC4A4","#5EAA82","#2FA36B","#278A5B","#21744D","#1C6142","#184F36","#123D29"];
export const SCALE_TEAL = ["#E4F2EF","#B7DCD5","#8CC4BA","#5FA89D","#3B93AD","#337D88","#2B6771","#24525A","#1D3E45","#162B30"];
export const SCALE_RED = ["#F5E4E5","#E6C4C7","#D6A0A5","#C77D84","#D94A55","#BE3A46","#A32B36","#8A2029","#6E1720","#520F17"];
export const SCALE_ORANGE = ["#F3E7DA","#E3CDB0","#D2B186","#C2966A","#D9822B","#BE6F22","#A25C1B","#864A15","#6B3A11","#512B0C"];
export const SCALE_YELLOW = ["#F2EDD3","#E4DAB0","#D4C48A","#C4AE67","#C9912F","#B27F27","#9A6D20","#835C1B","#6C4B16","#553A11"];
export const SCALE_VIOLET = ["#EDEAF4","#D6D0E6","#BEB6D6","#A79BC7","#8E80B8","#7C6BC4","#6859A8","#57498D","#463A72","#352B57"];
export const SCALE_INDIGO = ["#E7EAF2","#C9D2E4","#ABBBD5","#8DA3C6","#6E86AE","#5C7296","#4B5E7D","#3A4A64","#29364B","#1B2331"];
export const SCALE_PINK = ["#F3E7EB","#E0C6CE","#CDA5B1","#BA8494","#A66277","#8E5365","#764553","#5E3743","#462933","#321C23"];
export const SCALE_GRAPE = ["#EFEAF3","#D9D0E2","#C3B6D1","#AD9CC0","#8E80B8","#7C6BAB","#695A92","#574A79","#453B60","#332C47"];
export const SCALE_LIME = ["#EEF0DC","#DADFB4","#C6CE8C","#B2BD65","#9AA84E","#849140","#6E7A34","#586329","#434C1F","#2F3615"];

// ----- Semantic tokens (single place everything imports) -----
export const POSITIVE = POSITIVE_COLOR; // green up
export const NEGATIVE = NEGATIVE_COLOR; // red down
export const NEUTRAL = "#9B9B9B";
export const ERROR = NEGATIVE_COLOR;
export const WARNING = "#C9912F";
export const INFO = "#4A8FD8";

/** Derive an rgba() tint from any anchor above — keeps alphas out of components. Delegates to the one implementation in `./alpha`. */
export function alpha(hex: string, a: number): string {
  return alphaImpl(hex, a);
}

// ----- Semantic border colors ------------------------------------------------
// Decorative separators and state-carrying outlines share one vocabulary. Every
// value derives from an existing anchor through alpha() (or is the canonical
// hairline itself), so retuning an anchor re-themes every border with it and no
// raw hex ever appears outside this file. Mirrored into @theme in tailwind.css.
export const BORDER_SUBTLE = alpha(BORDER_COLOR, 0.6);   // faint dividers
export const BORDER_DEFAULT = BORDER_COLOR;              // canonical hairline
export const BORDER_STRONG = alpha(TEXT_MUTED_COLOR, 0.6); // emphasized edge
// Control boundary (R-25): a form control's outline is a meaningful graphic,
// not a decorative hairline, so it must hold >= 3:1 on every surface —
// BORDER measures only 1.19–1.61:1 and BORDER_STRONG 2.92:1 on SURFACE_ALT.
// 0.65 is the darkest 0.05 alpha step that clears the tightest surface
// (3.19:1 there; 0.61 passes by 0.001 with no margin). Deliberately outside
// BORDER_RAMP below, which stays the decorative divider ramp.
export const BORDER_CONTROL = alpha(TEXT_MUTED_COLOR, 0.65);
export const BORDER_FOCUS = alpha(PRIMARY, 0.9);          // keyboard focus ring
export const BORDER_POSITIVE = alpha(POSITIVE_COLOR, 0.7);
export const BORDER_NEGATIVE = alpha(NEGATIVE_COLOR, 0.7);
export const BORDER_WARNING = alpha(WARNING, 0.7);
export const BORDER_INFO = alpha(INFO, 0.7);
export const BORDER_DISABLED = alpha(TEXT_MUTED_COLOR, 0.25);

/**
 * Border ramp, weakest → strongest: a faint divider, the canonical hairline,
 * an emphasized edge. `base` is the same value as BORDER, so a consumer can
 * read the whole ramp from one place instead of picking three exports.
 */
export const BORDER_RAMP = {
  subtle: BORDER_SUBTLE,
  base: BORDER_DEFAULT,
  strong: BORDER_STRONG,
} as const;
export type BorderStep = keyof typeof BORDER_RAMP;

/** Tabular/mono numeral stack for price, P&L, OI and IV columns. */
export const MONO = 'ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace';

/** Dialog / modal drop shadow — flat design: one soft shadow, no elevation tint. */
export const DIALOG_SHADOW = "0 8px 32px rgba(0, 0, 0, 0.5)";

// ----- Elevation ramp -------------------------------------------------------
/**
 * Overlay elevation, 0 (flat) → 3 (top layer), keyed numerically so a consumer
 * reads a step from a role map. Overlays only: popover/menu/tooltip 1, toast 2,
 * dialog and drawer 3. Cards and panels are deliberately flat — the surface
 * ramp, not a shadow, carries their hierarchy.
 *
 * Step 3 is the existing DIALOG_SHADOW, so wiring the ramp onto dialogs changes
 * nothing visually; the lower steps are new but unused until a later lane.
 */
export const ELEVATION = {
  0: "none",
  1: "0 1px 3px rgba(0, 0, 0, 0.35), 0 1px 2px rgba(0, 0, 0, 0.25)",
  2: "0 4px 16px rgba(0, 0, 0, 0.45), 0 2px 6px rgba(0, 0, 0, 0.3)",
  3: DIALOG_SHADOW,
} as const;
export type ElevationLevel = keyof typeof ELEVATION;

/** Which overlay owns which step. A card has no role here on purpose. */
export const ELEVATION_ROLES = {
  popover: 1,
  toast: 2,
  dialog: 3,
  drawer: 3,
} as const satisfies Record<string, ElevationLevel>;

export const ELEVATION_POPOVER = ELEVATION[ELEVATION_ROLES.popover];
export const ELEVATION_TOAST = ELEVATION[ELEVATION_ROLES.toast];
export const ELEVATION_DIALOG = ELEVATION[ELEVATION_ROLES.dialog];
export const ELEVATION_DRAWER = ELEVATION[ELEVATION_ROLES.drawer];

// Text / surfaces
export const TEXT = TEXT_COLOR;
export const TEXT_MUTED = TEXT_MUTED_COLOR;
export const BG = BG_COLOR;
export const SURFACE = SURFACE_COLOR;
export const SURFACE_ALT = SURFACE_ALT_COLOR;
export const BORDER = BORDER_COLOR;
export const SURFACE_TEXT = TEXT_COLOR;

/** Surface ramp, page → panel → raised, with the hairline that separates them. */
export const SURFACES = { page: BG, panel: SURFACE, raised: SURFACE_ALT, border: BORDER } as const;

// ----- Interaction-state layers --------------------------------------------
// A state is an alpha() tint painted over whatever surface owns the control,
// never a standalone colour, so hover reads the same on page, panel and raised.
// Alphas are capped by the muted ink: TEXT_MUTED is 5.60:1 on SURFACE_ALT, so a
// 0.10 active wash drops it below AA there; 0.07 keeps every ink × layer ×
// surface pair >= 4.5:1 (contrast.test.ts asserts the whole matrix).
export const STATE_HOVER = alpha(TEXT_COLOR, 0.06);
export const STATE_ACTIVE = alpha(TEXT_COLOR, 0.07);
export const STATE_SELECTED = alpha(PRIMARY, 0.12);
export const STATE_FOCUS = alpha(PRIMARY, 0.9);
export const STATE_DISABLED = alpha(TEXT_MUTED_COLOR, 0.12);

// Text-state inks. Hover / active / focus keep the full text ink (the layer
// carries the change); selected reads amber; disabled stays on muted ink and is
// made inert by the control's opacity + aria-disabled, never by sub-AA text.
export const TEXT_HOVER = TEXT_COLOR;
export const TEXT_ACTIVE = TEXT_COLOR;
export const TEXT_SELECTED = PRIMARY;
export const TEXT_FOCUS = TEXT_COLOR;
export const TEXT_DISABLED = TEXT_MUTED_COLOR;

/** State layers keyed for consumers that paint a whole family. */
export const INTERACTION_STATES = {
  hover: STATE_HOVER,
  active: STATE_ACTIVE,
  selected: STATE_SELECTED,
  focus: STATE_FOCUS,
  disabled: STATE_DISABLED,
} as const;

// ----- Motion --------------------------------------------------------------
// Strings so they drop straight into CSS (and into the :root mirror in
// tailwind.css). Fast = state feedback, base = disclosure, slow = overlay
// enter/exit; standard easing for both directions, emphasized when an overlay
// should feel deliberate. CSS-only: no runtime animation engine.
export const MOTION_DURATION_FAST = "120ms";
export const MOTION_DURATION_BASE = "180ms";
export const MOTION_DURATION_SLOW = "280ms";
export const MOTION_EASING_STANDARD = "cubic-bezier(0.2, 0, 0, 1)";
export const MOTION_EASING_EMPHASIZED = "cubic-bezier(0.05, 0.7, 0.1, 1)";
export const MOTION = {
  fast: MOTION_DURATION_FAST,
  base: MOTION_DURATION_BASE,
  slow: MOTION_DURATION_SLOW,
  standard: MOTION_EASING_STANDARD,
  emphasized: MOTION_EASING_EMPHASIZED,
} as const;

// Muted pattern/chart accent palette (professional desk look, not neon).
export const PATTERN_LINE_COLORS = [
  "#C9A227", // muted gold — selected pattern
  "#5B8DEF", // muted blue
  "#4C9A8F", // muted teal
  "#8C9BAA", // slate
  "#B07A3C", // bronze
  "#6F8FAF", // steel blue
  "#9A8C6A", // khaki
  "#7F8B99", // grey
];
export const PATTERN_BOUNDARY = ["#5B8DEF", "#C9A227"];
export const PATTERN_CONFIRMED = "#4C9A8F";
export const PATTERN_FORMING = "#5B8DEF";
export const PATTERN_FAILED = "#C05A5A";
export const PATTERN_MARGINAL = "#C9A227";

// Trading markers (vivid green/red on dark)
export const MARKER_ENTRY = PRIMARY;
export const MARKER_TP = POSITIVE_COLOR;
export const MARKER_SL = NEGATIVE_COLOR;
export const MARKER_EOD = WARNING;
export const MARKER_BUY = POSITIVE_COLOR;
export const MARKER_SELL = NEGATIVE_COLOR;
export const MARKER_STOP_LOSS = NEGATIVE_COLOR;
export const MARKER_CUSTOM = "#8250DF";
export const MARKER_BORDER = "#FFFFFF";
export const MARKER_MAX_HOLDING = "#F0883E";

export const BULLISH = POSITIVE_COLOR;
export const BEARISH = NEGATIVE_COLOR;

export const EXIT_COLORS: Record<string, string> = {
  TP: POSITIVE_COLOR,
  SL: NEGATIVE_COLOR,
  EOD: WARNING,
};
export const EXIT_DEFAULT = WARNING;

// Chart overlays / tooltips / axis (dark theme)
/** A tooltip is a popover: it sits on the raised step of the ramp, not between steps. */
export const TOOLTIP_BG = SURFACE_ALT_COLOR;
export const TOOLTIP_BORDER = BORDER_COLOR;
export const TOOLTIP_TEXT = TEXT_COLOR;
export const AXIS_LINE = BORDER_COLOR;
// Chart grid splitters keep their own value: they are chart ink, not chrome, so
// they must not move when the surface ramp is retuned.
export const CHART_SPLIT_COLOR = "#15181C";
export const AXIS_SPLIT = CHART_SPLIT_COLOR;
export const CHART_BG = BG_COLOR;
/** Pure-black plot background for the TradingView (lightweight-charts) panels. */
export const CHART_TV_BG = BG_COLOR;
export const CHART_TEXT = TEXT_COLOR;
export const CHART_BORDER = BORDER_COLOR;
export const CHART_SPLIT = CHART_SPLIT_COLOR;
export const CHART_CROSSHAIR = "#6B7280";
export const CHART_OVERLAY = "rgba(14, 16, 18, 0.95)";
export const CHART_DROPDOWN = "rgba(21, 24, 28, 0.96)";
export const CHART_DATAZOOM_BG = BG_COLOR;
export const DATAZOOM_FILLER = alpha(POSITIVE, 0.15);

// ----- Sector-history chart palette ----------------------------------------
// Data inks for the sector-history visuals. Charts carry data, chrome carries
// controls, so these hues stay separate from the amber PRIMARY. Neutral, muted
// and ink reuse the global surface/text ramp instead of near-miss copies, and
// every generated fill is contrast-checked in paletteFeature.test.tsx.
/** Single-series line. */
export const CHART_LINE = "#7DD3FC";
/** Top-3 accent shared by ranks, movers and transition nodes. */
export const CHART_TOP3 = "#F2CC60";
/** Current-state accent (dot, selection, "now" side of a transition). */
export const CHART_CURRENT = "#56D4DD";
/** Inactive / previous / axis annotation ink for chart marks. */
export const CHART_MUTED = TEXT_MUTED_COLOR;
/** Signed return: negative side (blue, not the UI red). */
export const CHART_NEGATIVE = "#4C9AFF";
/** Signed return: positive side (orange, not the UI green). */
export const CHART_POSITIVE = "#F59E0B";
/** Zero / no-move fill: the raised surface step, so flat reads as the panel. */
export const CHART_NEUTRAL = SURFACE_ALT_COLOR;
/** Chart-fill inks; WCAG contrast picks between them, never a human eye. */
export const CHART_INK_LIGHT = TEXT_COLOR;
export const CHART_INK_DARK = BG_COLOR;

/** Rank ramp: 1 (strongest) through N (weakest). */
export const CHART_RANK_STOPS = [
  CHART_TOP3,
  "#C9E265",
  "#67D4D0",
  "#2E9BC6",
  "#1D6FA5",
  "#123B5E",
  "#0B1F33",
] as const;

/** Share-of-total ramp: zero intensity through a full bar. */
export const CHART_SHARE_STOPS = [
  CHART_RANK_STOPS[6],
  CHART_RANK_STOPS[5],
  CHART_RANK_STOPS[4],
  CHART_RANK_STOPS[3],
  CHART_CURRENT,
] as const;

// ----- Agri (mandi) redesign palette ---------------------------------------
// Mandi prices are levels, not P&L, so this palette deliberately avoids the
// terminal bull/bear green/red pair: direction reads as cool-vs-warm ink and
// every categorical hue clears 4.5:1 as text on SURFACE. Seasonality is a
// diverging *deviation-from-own-average* scale (blue < average, amber >
// average); each stop carries either the off-white or the page ink at >=4.5:1,
// chosen by pickTextColor() rather than by eye.
/** Focused hero line and the selected cell in the small-multiple grid. */
export const AGRI_ACCENT = "#8C9DFF";
/** De-emphasised context lines behind the focused series. */
export const AGRI_CONTEXT = "#7A8899";
/** Non-terminal direction ink: cool = up, warm terracotta = down. */
export const AGRI_UP = "#6FB1FF";
export const AGRI_DOWN = "#E8906B";
/** Values outside the 1.5×IQR fence in the mandi dispersion plot. */
export const AGRI_OUTLIER = "#C58AF9";
/** Stable series colours for ranking / comparison marks. */
export const AGRI_CATEGORICAL = [
  "#6FB1FF",
  "#F2B84B",
  "#9B8CF7",
  "#4FC3B0",
  "#E8906B",
  "#B9C97E",
] as const;
/** Below average → neutral → above average; dark enough for direct cell labels. */
export const AGRI_SEASON_STOPS = [
  "#224A70",
  "#2B5C8A",
  "#316A9C",
  // The neutral stop must stay visible against the panel: the old #242A33
  // sat at 1.25:1, so near-average cells looked unpainted.
  "#62676F",
  "#805C22",
  "#A87628",
  "#C99233",
] as const;

// --- Desk / terminal surface for the Nifty analytics panels ----------------
// Deep panel, hairline border, CE-blue / PE-orange legs, mint net-gamma.
// The desk reuses the global ramp rather than a near-miss copy of it: it had
// its own #2A2E35 / #15181C pair, one notch off the ramp, so a desk panel
// could not be told from a standard panel and retuning the ramp missed it.
export const TERM_BG = BG_COLOR;
export const TERM_BORDER = BORDER_COLOR;
export const TERM_HEADER = SURFACE_ALT_COLOR;
export const TERM_CE = "#4F8BFF";
export const TERM_PE = "#FF8A3D";
export const TERM_GAMMA = POSITIVE_COLOR;
export const TERM_GAMMA_NEG = NEGATIVE_COLOR;
export const TERM_SPOT = INFO;
export const TERM_FLIP = WARNING;

// P&L / indicators / OI / pivots
export const PERF_POSITIVE = POSITIVE_COLOR;
export const PERF_NEGATIVE = NEGATIVE_COLOR;
export const BOT_RUNNING = POSITIVE_COLOR;
export const BOT_STOPPED = TEXT_MUTED_COLOR;
/** Selected bot card — selection ink, not an error: PRIMARY, never red. */
export const BOT_SELECTED_BG = alpha(PRIMARY, 0.16);
// OI is side-coded, not directional: calls are blue, puts orange. Green/red
// here implied bullish/bearish P&L, which is wrong for open interest and
// clashed with the smile legend (CE blue / PE orange).
export const OI_CALL = INFO;
export const OI_PUT = WARNING;

// Strike-level semantics, shared by the chain rows, summary strip and report:
// a call wall is resistance (red), a put wall is support (green), max pain is
// the amber equilibrium. Do not reuse OI_CALL/OI_PUT for these.
export const LEVEL_CALL_WALL = NEGATIVE_COLOR;
export const LEVEL_PUT_WALL = POSITIVE_COLOR;
export const LEVEL_MAX_PAIN = WARNING;
export const LEVEL_SUPPORT = POSITIVE_COLOR;
export const LEVEL_RESISTANCE = NEGATIVE_COLOR;
export const INDICATOR_LINE = PRIMARY;
export const INDICATOR_BLUE_A = "#4D99FF";
export const INDICATOR_BLUE_B = "#1A5CD6";
export const PIVOT_R1 = NEGATIVE_COLOR;
export const PIVOT_PP = "#9772FF";
export const PIVOT_S1 = POSITIVE_COLOR;
export const PIVOT_S2 = "#0FB5D9";
export const PIVOT_CUSTOM = "#8250DF";
export const PIVOT_OR_HIGH = "#4D99FF";
export const PIVOT_OR_LOW = "#0FB5D9";
export const PIVOT_52W_HIGH = "#FF7B72";
export const PIVOT_52W_LOW = "#8250DF";
export const CHART_AVG_ENTRY = "#D29922";
export const CHART_TRADE_EXIT = "#F0883E";

// Sector treemap
export const SECTOR_STRONG_GREEN = "#2E7D5B";
export const SECTOR_GREEN = "#3E8E6A";
export const SECTOR_LIGHT_GREEN = "#345B4A";
export const SECTOR_STRONG_RED = "#B05A53";
export const SECTOR_RED = "#9E4640";
export const SECTOR_LIGHT_RED = "#5E3B39";
export const SECTOR_NEUTRAL = "#242A31";

// Heatmap value ramp. Kept apart from the SECTOR_* fill tokens: a treemap tile
// is a *value*, and the muted sector ramp left green/red barely distinguishable
// at a glance (sat 0.46/0.37). These hold mid luminance so white labels stay
// legible while the two directions separate cleanly.
export const RAMP_STRONG_GREEN = "#0E8A4F";
export const RAMP_GREEN = "#1FA76A";
export const RAMP_NEUTRAL = "#20262E";
export const RAMP_RED = "#D0454C";
export const RAMP_STRONG_RED = "#A82932";

// Legacy market-map green/red ramp. Kept exported for callers/tests that still
// import it, but the Market heatmap no longer paints with it — see VIRIDIS_STOPS.
// The shared RAMP_* stops above remain byte-pinned by the NSE/sector snapshots.
export const MARKET_RAMP_STRONG_GREEN = "#3FD48A";
export const MARKET_RAMP_NEUTRAL = "#606A76";
export const MARKET_RAMP_RED = "#E86E78";
export const MARKET_RAMP_STRONG_RED = "#FF939B";

// Market heatmap: a token-derived diverging red → neutral → green ramp.
// Red means negative, the raised surface means neutral/flat, green means
// positive. Each side fades toward the midpoint by alpha, so magnitude reads as
// intensity. Every stop derives from NEGATIVE_COLOR / POSITIVE_COLOR /
// SURFACE_ALT — retune an anchor and the whole scale follows, with no stray
// hue of its own. The alpha fade is flattened to a hex over the neutral by
// compositeOver(): the treemap's rgb interpolator cannot parse rgba() strings.
const heatStop = (color: string, a: number) => compositeOver(color, SURFACE_ALT, a);
export const RED_GREEN_HEATMAP_STOPS = [
  heatStop(NEGATIVE_COLOR, 1.0),
  heatStop(NEGATIVE_COLOR, 0.75),
  heatStop(NEGATIVE_COLOR, 0.5),
  heatStop(NEGATIVE_COLOR, 0.25),
  SURFACE_ALT,
  heatStop(POSITIVE_COLOR, 0.25),
  heatStop(POSITIVE_COLOR, 0.5),
  heatStop(POSITIVE_COLOR, 0.75),
  heatStop(POSITIVE_COLOR, 1.0),
] as const;

export const VIRIDIS_STOPS = RED_GREEN_HEATMAP_STOPS;

// Sector rotation (RRG quadrants + rotation status) — muted, never neon.
export const ROTATION_LEADING = "#4C9A8F";
export const ROTATION_IMPROVING = "#5B8DEF";
export const ROTATION_WEAKENING = "#C9A227";
export const ROTATION_LAGGING = "#C05A5A";
export const ROTATION_HEATING = "#F0883E";
export const ROTATION_COOLING = "#5B8DEF";

/** Text/icon on a saturated tile or badge fill. */
export const TEXT_ON_ACCENT = "#FFFFFF";

// Tinted row backgrounds — derived, so a tint can never sit on a hue of its own.
export const TINT_POSITIVE = alpha(POSITIVE, 0.12);
export const TINT_NEGATIVE = alpha(NEGATIVE, 0.12);
export const TINT_LOSS_ROW = alpha(NEGATIVE, 0.12);
export const TINT_TEST_TRADE = alpha(WARNING, 0.12);

// Volume / ORB / IV areas. A range band and an IV skew band are informational,
// not bullish or bearish, so they read INFO — a red band reads as a loss.
export const VOLUME_BULLISH = alpha(POSITIVE, 0.45);
export const VOLUME_BEARISH = alpha(NEGATIVE, 0.45);
export const ORB_AREA = alpha(INFO, 0.15);
export const IV_AREA_START = alpha(INFO, 0.3);
export const IV_AREA_END = alpha(INFO, 0);

// ----- Nifty tape terminal palette ----------------------------------------
// A deliberate standalone "terminal" palette for the Nifty tape table (pitch
// black desk, blue call/put deltas, brown Net, blue/brown spot-flip tints).
// These are chart-specific hues that have no global-app equivalent, so they
// live here as the single source rather than as inline hexes in the table.
export const TAPE_CELL_RULE = "#141414";
export const TAPE_HEADER_RULE = "#2A2A2A";
export const TAPE_COL_RULE = "#1F1F1F";
export const TAPE_ROW_HOVER = "#101418";
export const TAPE_ROW_LATEST = "#0A0F16";
export const TAPE_SPOT = "#F2CC60";
export const TAPE_CALL_DOI = "#80B5FF";
export const TAPE_PUT_DOI = "#8AA4C2";
export const TAPE_NET_HUE = "#7A4D16";
export const TAPE_NET_TEXT = "#FFDDB3";
export const TAPE_POS_HUE = "#1F7FFF";
export const TAPE_FLIP_POS_TEXT = "#B3D1FF";
export const TAPE_NEG_HUE = "#DB6D28";
export const TAPE_FLIP_NEG_TEXT = "#FFC680";

// ----- Replay / tick terminals ---------------------------------------------
// Shared status-chip surfaces for the replay review panels, the lightweight-charts
// series hues, and the SMC trade-stack hues. One-offs with no global-app
// equivalent, so they live here as the single source.
export const REPLAY_CHIP_BG = "#1F2937";
export const REPLAY_CHIP_BG_ERROR = "#3B1D1D";
export const REPLAY_CHIP_TEXT_ERROR = "#F87171";
export const REPLAY_CHART_TEXT = "#E5E7EB";
export const REPLAY_CHART_MUTED = "#9CA3AF";
export const REPLAY_BG = "#111111";
export const SERIES_VWAP = "#F0B90B";
export const SERIES_STACK_DEFAULT = "#6B7280";
export const STACK_MOMENTUM = "#2563EB";
export const STACK_REVERSION = "#A855F7";
export const STACK_REVERSION_TEXT = "#CE9BFC";

// ----- Legacy light/dark aliases (app is DARK theme) -----
export const TOOLTIP_DARK_BG = TOOLTIP_BG;
export const TOOLTIP_LIGHT_BG = "#FFFFFF";
export const TOOLTIP_DARK_BORDER = TOOLTIP_BORDER;
export const TOOLTIP_LIGHT_BORDER = "#D0D7DE";
export const TOOLTIP_DARK_TEXT = TOOLTIP_TEXT;
export const TOOLTIP_LIGHT_TEXT = "#0D1117";
export const AXIS_DARK_LINE = AXIS_LINE;
export const AXIS_LIGHT_LINE = "#D0D7DE";
export const AXIS_DARK_SPLIT = AXIS_SPLIT;
export const AXIS_LIGHT_SPLIT = "#EFF2F5";
export const CHART_DARK_BG = CHART_BG;
export const CHART_LIGHT_BG = "#FFFFFF";
export const CHART_DARK_OVERLAY = CHART_OVERLAY;
export const CHART_LIGHT_OVERLAY = "rgba(255, 255, 255, 0.95)";
export const CHART_DARK_DROPDOWN = CHART_DROPDOWN;
export const CHART_LIGHT_DROPDOWN = "rgba(255, 255, 255, 0.9)";
export const CHART_DARK_TEXT = CHART_TEXT;
export const CHART_LIGHT_TEXT = "#0D1117";
export const CHART_DARK_MUTED = CHART_MUTED;
export const CHART_LIGHT_MUTED = "#57606A";
export const CHART_DARK_BORDER = CHART_BORDER;
export const CHART_LIGHT_BORDER = "#D0D7DE";
export const CHART_DARK_SPLIT = CHART_SPLIT;
export const CHART_LIGHT_SPLIT = "#EFF2F5";
export const ERROR_COLOR = ERROR;
export const CHART_DARK_DATAZOOM_BG = CHART_DATAZOOM_BG;
export const CHART_LIGHT_DATAZOOM_BG = "#FFFFFF";

// ----- NinjaTrader high-contrast SMC POC tokens -----
export const NT_BG = "#0E0E0E";
export const NT_GRID = "#2A2A2A";
export const NT_CANDLE_BULL = "#00FF88";
export const NT_CANDLE_BEAR = "#FF3B30";

// ----- Layout tokens -----
export const FIN_HEADER_H = 48;   // header height
export const FIN_OUTER_PAD = 16;  // horizontal padding
export const NT_FVG_BULL_FILL = "rgba(0,255,136,0.18)";
export const NT_FVG_BULL_STROKE = "rgba(0,255,136,0.9)";
export const NT_FVG_BEAR_FILL = "rgba(255,59,48,0.18)";
export const NT_FVG_BEAR_STROKE = "rgba(255,59,48,0.9)";
export const NT_IFVG_FILL = "rgba(255,215,0,0.22)";
export const NT_IFVG_STROKE = "#FFD700";
export const NT_HLINE = "#38BDF8";
export const NT_TREND = "#A78BFA";

// ----- Backward-compat aliases -----
export const BLACK = "#010409";
export const BROWN = "#30363D";
export const BROWN_DARK = "#0D1117";
export const CREAM = "#F0F6FC";
export const TRADING_GREEN = POSITIVE_COLOR;
export const TRADING_RED = NEGATIVE_COLOR;

// ----- TradingView lightweight-charts one-offs -----------------------------
// Bright label hues for the trade markers and RSI guides: deliberately more
// vivid than the candle bodies so labels stay legible at a glance.
const TV_HUE_RED = "#FF5252";
const TV_HUE_GREEN = "#00E676";
export const TV_ENTRY_BUY = "#38BDF8";
export const TV_ENTRY_SELL = "#FF9F43";
export const TV_EXIT_TP = TV_HUE_GREEN;
export const TV_EXIT_SL = TV_HUE_RED;
export const TV_EXIT_OTHER = "#FFD166";
export const TV_SERIES_TEXT = "#E5E7EB";
export const RSI_OVERBOUGHT = TV_HUE_RED;
export const RSI_OVERSOLD = TV_HUE_GREEN;

// ----- ΔOI heatmap (doiHeatmap) ---------------------------------------------
// Net ΔOI (ΔCE+ΔPE) cells: teal = positions added, orange = positions closed.
// Pill inks pair with their fills (checked in contrast.test.ts); DOI_AFTER_*
// are the episode aftermath verdict inks (FELL / RALLY / FLAT).
export const DOI_ADDED = "#2DB4DC";
export const DOI_CLOSED = "#FF6E3C";
export const DOI_ADDED_PILL_TEXT = "#03252E";
export const DOI_CLOSED_PILL_TEXT = "#2B0E02";
export const DOI_MOMENT_PILL = "#F2F4F8";
export const DOI_PILL_TEXT = "#11141A";
export const DOI_AFTER_FELL = "#FF5C6C";
export const DOI_AFTER_RALLY = "#2FE08A";
export const DOI_AFTER_FLAT = "#9AA3B2";

// ----- Option payoff chart tooltip -----------------------------------------
export const OPTION_PAYOFF_TOOLTIP_TEXT = "#E6EDF3";

// ----- Nifty flow strip (OI flow ticks) -------------------------------------
export const FLOW_BULL = "#16A34A";
export const FLOW_BEAR = "#DC2626";
export const FLOW_STRUCT = "#F59E0B";

// ----- Nifty unusual-volume terminal ---------------------------------------
// Pitch-black desk with its own CE-blue / PE-orange leg hues; these are
// chart-specific and have no global-app equivalent.
export const UNUSUAL_TERM_BORDER = "#1A1A1A";
export const UNUSUAL_CE = "#5B9CF6";
export const UNUSUAL_PE = "#F2A65A";
export const UNUSUAL_PILL_ACTIVE = "#2FC0AC";
export const UNUSUAL_PILL_ACTIVE_TEXT = "#8AE6D4";
export const UNUSUAL_PILL_BORDER = "#30363D";
export const UNUSUAL_PILL_TEXT = "#8B949E";

// ----- Unified options workspace -------------------------------------------
// /options is not a separate theme: it is the app design system. Chrome and
// surfaces alias the global ramp, accent/selection alias PRIMARY (amber), and
// the side/P&L inks alias the shared data semantics. Call/put are side codes,
// not directions, so they reuse INFO/WARNING; profit/loss reuse POSITIVE/
// NEGATIVE. Text always carries the meaning; colour only reinforces it.
export const OPTIONS_BG = BG;
export const OPTIONS_SURFACE = SURFACE;
export const OPTIONS_RAISED = SURFACE_ALT;
export const OPTIONS_BORDER = BORDER;
export const OPTIONS_TEXT = TEXT;
export const OPTIONS_MUTED = TEXT_MUTED;
export const OPTIONS_ACCENT = PRIMARY;
export const OPTIONS_SELECT = PRIMARY;
export const OPTIONS_CALL = INFO;
export const OPTIONS_PUT = WARNING;
export const OPTIONS_PROFIT = POSITIVE;
export const OPTIONS_LOSS = NEGATIVE;
export const OPTIONS_WARN = WARNING;

// ----- Patterns applied-filter chip ----------------------------------------
export const PATTERN_CHIP_BG = "#484F58";

// ----- Visualisation palette (charts / data inks) --------------------------
// Visualisations may use this palette instead of the app's semantic theme
// colours: data inks must stay legible and distinct across every chart form,
// which the amber chrome and bull/bear pairs cannot guarantee. Scales follow
// D3 (schemeRdBu / schemeTableau10) and ECharts example defaults. Never inline
// a hex in a component — add it here so the single-source guards stay green.
export const VIZ_BG = "#0B0E14";
export const VIZ_PANEL = "#151A22";
export const VIZ_TEXT = "#EAECEF";
export const VIZ_MUTED = "#9AA4B2";
export const VIZ_GRID = "#2A303B";
export const VIZ_UP = "#26A269";
export const VIZ_DOWN = "#D9485F";
/** 9-stop diverging scale, negative (red) → positive (blue); D3 schemeRdBu[9]. */
export const VIZ_SCALE = [
  "#67001F", "#B2182B", "#D6604D", "#F4A582", "#FDDBC7",
  "#D1E5F0", "#92C5DE", "#4393C3", "#2166AC",
];
/** 10 categorical series colours; D3 schemeTableau10. */
export const VIZ_CATEGORICAL = [
  "#4E79A7", "#F28E2C", "#E15759", "#76B7B2", "#59A14F",
  "#EDC949", "#AF7AA1", "#FF9DA7", "#9C755F", "#BAB0AB",
];

// ----- Order-flow inks -----------------------------------------------------
// A dedicated, higher-chroma set for the depth/footprint surface. The
// Tableau10 ramp above is deliberately muted; order flow needs five roles that
// separate at a glance without falling back to the app's bull/bear pair.
export const ORDERFLOW_BID = "#38BDF8";    // resting bid wall / touch
export const ORDERFLOW_ASK = "#C084FC";    // resting ask wall
export const ORDERFLOW_BUY = "#34D399";    // buyer-initiated volume
export const ORDERFLOW_SELL = "#FB7185";   // seller-initiated volume
export const ORDERFLOW_UNUSUAL = "#FACC15"; // >= p99 / p95 highlight
export const ORDERFLOW_POC = "#FBBF24";    // point of control
export const ORDERFLOW_CANDLE_UP = "#F1F5F9";   // neutral reference candle
export const ORDERFLOW_CANDLE_DOWN = "#94A3B8";
export const ORDERFLOW_PRINT_BUY = "#A3E635";   // large executed print
export const ORDERFLOW_PRINT_SELL = "#FB923C";

// P&L visualisations use VIZ_SCALE_PNL; never invert gain/loss.
// RdBu puts positive in blue, which contradicts the green P&L text everywhere
// else in the app. This ramp keeps loss red → neutral → gain green, derived from
// the VIZ_DOWN/VIZ_UP anchors over a dark neutral that still clears 3:1 on VIZ_BG.
const VIZ_PNL_NEUTRAL = "#646C78";
const vizPnlStop = (color: string, a: number) => compositeOver(color, VIZ_PNL_NEUTRAL, a);
export const VIZ_SCALE_PNL = [
  vizPnlStop(VIZ_DOWN, 1.0),
  vizPnlStop(VIZ_DOWN, 0.75),
  vizPnlStop(VIZ_DOWN, 0.5),
  vizPnlStop(VIZ_DOWN, 0.25),
  VIZ_PNL_NEUTRAL,
  vizPnlStop(VIZ_UP, 0.25),
  vizPnlStop(VIZ_UP, 0.5),
  vizPnlStop(VIZ_UP, 0.75),
  vizPnlStop(VIZ_UP, 1.0),
];
