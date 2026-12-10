// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";
import { alpha, BG, DOI_ADDED, DOI_AFTER_FLAT, DOI_CLOSED, DOI_PILL_TEXT, MARKER_BORDER, PRIMARY } from "@/ui/palette";
import type { ChainMap } from "./chainTuple";
import {
  buildDoiHeatmap,
  type DoiMode,
  type DoiTapeRow,
} from "./doiHeatmap";
import {
  NiftyDoiHeatmap,
  percentileTagFor,
  prepareDoiDisplay,
} from "./NiftyDoiHeatmap";
import { doiGeom, doiHeatGradientCss, heatPosForFrac, paintDoiHeatmap, type DoiPaintInput } from "./NiftyDoiHeatmap.paint";
import { drawCalloutBoxes, drawCalloutLeaders, drawSpotLabel, planEpisodeCallouts } from "./NiftyDoiHeatmap.paintOverlays";
import { chainAt, isoAt, r } from "./reportTestFixtures";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** Chain from per-strike [ceOi, peOi] legs (tuple idx 2/3 per chainTuple). */
function chainOf(entries: Record<number, [number, number]>): ChainMap {
  const out: Record<string, (number | null)[]> = {};
  for (const [strike, [ce, pe]] of Object.entries(entries)) {
    out[strike] = [10, 12, ce, pe, 100, 100];
  }
  return out;
}

/**
 * 7 frames, spot 10100→10160. Strike 10000: ΔCE +1000/frame, ΔPE flat.
 * Strike 10100: ΔCE flat, ΔPE +2000/frame. Strike 10200: flat.
 * d5 nonzero |net| sorted = [1k,2k,2k,3k,4k,4k,5k,5k,6k,8k,10k,10k] (max 10k);
 * since-open max = 12k. Frame4/strike10100 d5: ΔPE +8k → ≥p75 tag.
 */
function fixtureRows(): DoiTapeRow[] {
  return Array.from({ length: 7 }, (_, i) => ({
    t: isoAt(i),
    spot: 10_100 + i * 10,
    ce_oi: 0,
    pe_oi: 0,
    walls: { call: 10_200, put: 10_000 },
    chain: chainOf({
      10_000: [i * 1_000, 5_000],
      10_100: [10_000, i * 2_000],
      10_200: [0, 0],
    }),
  }));
}

/** ResizeObserver that immediately reports a fixed box (height-mock pattern). */
function stubResizeObserver(width: number, height: number) {
  class MockResizeObserver {
    constructor(private cb: ResizeObserverCallback) {}
    observe(target: Element) {
      this.cb(
        [{ contentRect: { width, height }, target } as ResizeObserverEntry],
        this as never,
      );
    }
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal("ResizeObserver", MockResizeObserver);
}

describe("NiftyDoiHeatmap loaded render", () => {
  test("canvas data-cells is frames×strikes and the read line sign-checks extremes", () => {
    r(() => <NiftyDoiHeatmap rows={fixtureRows()} mode="d5" />);
    expect(screen.getByTestId("doi-heatmap-title")).toHaveTextContent("ΔOI heatmap");
    // 7 frames × 3 strikes.
    expect(screen.getByTestId("doi-heatmap-canvas")).toHaveAttribute("data-cells", "21");
    // write extreme = +10k first at frame5/strike10100; cover extreme is 0 → hidden.
    expect(screen.getByTestId("doi-heatmap-read")).toHaveTextContent("▲ +10k @10,100 09:20");
    expect(screen.getByTestId("doi-heatmap-read").textContent).not.toContain("▼");
    expect(screen.getByTestId("doi-heatmap-plot")).toHaveAttribute("role", "img");
    expect(screen.getByTestId("doi-heatmap-plot")).toHaveAttribute("tabindex", "0");
  });

  test("expand button renders only with onExpand and fires it", () => {
    const onExpand = vi.fn();
    const view = r(() => <NiftyDoiHeatmap rows={fixtureRows()} mode="d5" />);
    expect(screen.queryByTestId("doi-heatmap-expand")).not.toBeInTheDocument();
    view.unmount();
    r(() => <NiftyDoiHeatmap rows={fixtureRows()} mode="d5" onExpand={onExpand} />);
    fireEvent.click(screen.getByTestId("doi-heatmap-expand"));
    expect(onExpand).toHaveBeenCalledTimes(1);
  });
});

describe("NiftyDoiHeatmap mode toggle + legend", () => {
  test("toggle fires onModeChange, flips aria-pressed, and switches the scale max", () => {
    const [mode, setMode] = createSignal<DoiMode>("d5");
    const seen: DoiMode[] = [];
    r(() => (
      <NiftyDoiHeatmap
        rows={fixtureRows()}
        mode={mode()}
        onModeChange={(m) => {
          seen.push(m);
          setMode(m);
        }}
      />
    ));
    expect(screen.getByTestId("doi-heatmap-mode-d5")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("doi-heatmap-mode-since")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("doi-heatmap-scale-max")).toHaveTextContent("+10k");
    expect(screen.getByTestId("doi-heatmap-scale-min")).toHaveTextContent("−10k");
    const bar = screen.getByTestId("doi-heatmap-scale").querySelector("span[aria-hidden]");
    expect(bar?.getAttribute("style") ?? "").toContain("linear-gradient");

    fireEvent.click(screen.getByTestId("doi-heatmap-mode-since"));
    expect(seen).toEqual(["since"]);
    expect(screen.getByTestId("doi-heatmap-mode-d5")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("doi-heatmap-mode-since")).toHaveAttribute("aria-pressed", "true");
    // since-open max is 12k — the branch max recomputes on mode change.
    expect(screen.getByTestId("doi-heatmap-scale-max")).toHaveTextContent("+12k");
    expect(screen.getByTestId("doi-heatmap-scale-min")).toHaveTextContent("−12k");

    fireEvent.click(screen.getByTestId("doi-heatmap-mode-d5"));
    expect(seen).toEqual(["since", "d5"]);
    expect(screen.getByTestId("doi-heatmap-scale-max")).toHaveTextContent("+10k");
  });
});

describe("NiftyDoiHeatmap hover + keyboard", () => {
  test("pointer hover shows exact ΔCE/ΔPE/net/tag/spot/forward text for a known cell", () => {
    stubResizeObserver(800, 300);
    r(() => <NiftyDoiHeatmap rows={fixtureRows()} mode="d5" />);
    // Per-strike geom at 800×300: left 56, cellW 734/7≈104.9, cellH 278/3≈92.7.
    // Frame4 centre x≈528, strike-10100 row centre y≈145.
    fireEvent.mouseMove(screen.getByTestId("doi-heatmap-plot"), { clientX: 528, clientY: 145 });
    expect(screen.getByTestId("doi-heatmap-hover")).toHaveTextContent(
      "09:19 · 10,100 · ΔCE +0 · ΔPE +8k · net +8k · ≥p75 · spot 10,140 · +15m +20",
    );
  });

  test("narrow rail (<520px) drops clock, suffixes pts, pins readout to bottom", () => {
    stubResizeObserver(420, 300);
    r(() => <NiftyDoiHeatmap rows={fixtureRows()} mode="d5" />);
    // Per-strike geom at 420×300: left 56, cellW 354/7≈50.6, cellH≈92.7.
    fireEvent.mouseMove(screen.getByTestId("doi-heatmap-plot"), { clientX: 284, clientY: 146 });
    const bar = screen.getByTestId("doi-heatmap-hover");
    expect(bar.textContent).not.toContain("09:19 ·");
    expect(bar).toHaveTextContent("10,100 · ΔCE +0 · ΔPE +8k · net +8k · ≥p75 · spot 10,140 · +15m +20 pts");
    expect(bar.getAttribute("class") ?? "").toContain("bottom-1");
  });

  test("arrow keys move the hover frame/row and update the readout", () => {
    r(() => <NiftyDoiHeatmap rows={fixtureRows()} mode="d5" playheadT={isoAt(4)} />);
    const plot = screen.getByTestId("doi-heatmap-plot");
    // First key seeds at the playhead (frame4, nearest strike to spot 10140 = 10100).
    fireEvent.keyDown(plot, { key: "ArrowRight" });
    expect(screen.getByTestId("doi-heatmap-hover")).toHaveTextContent(
      "09:20 · 10,100 · ΔCE +0 · ΔPE +10k · net +10k · EXTREME · spot 10,150 · +15m +10",
    );
    fireEvent.keyDown(plot, { key: "ArrowLeft" });
    expect(screen.getByTestId("doi-heatmap-hover")).toHaveTextContent(
      "09:19 · 10,100 · ΔCE +0 · ΔPE +8k · net +8k · ≥p75 · spot 10,140 · +15m +20",
    );
    fireEvent.keyDown(plot, { key: "ArrowDown" });
    expect(screen.getByTestId("doi-heatmap-hover")).toHaveTextContent(
      "09:19 · 10,000 · ΔCE +4k · ΔPE +0 · net +4k · spot 10,140 · +15m +20",
    );
    fireEvent.keyDown(plot, { key: "ArrowUp" });
    expect(screen.getByTestId("doi-heatmap-hover")).toHaveTextContent("09:19 · 10,100");
    // Clamped at the top row/frame edges — extra keys never throw or wrap.
    fireEvent.keyDown(plot, { key: "ArrowUp" });
    fireEvent.keyDown(plot, { key: "ArrowUp" });
    expect(screen.getByTestId("doi-heatmap-hover")).toHaveTextContent("09:19 · 10,200");
  });
});

describe("NiftyDoiHeatmap measured-height branch", () => {
  const wideStrikes = Array.from({ length: 21 }, (_, i) => 10_000 + i * 50);
  const wideRows = (): DoiTapeRow[] =>
    Array.from({ length: 7 }, (_, i) => ({
      t: isoAt(i),
      spot: 10_500,
      ce_oi: 0,
      pe_oi: 0,
      chain: chainAt(wideStrikes, i * 100, 1_000),
    }));

  test("short plot (<180px) with >12 strikes collapses to 12 bands", () => {
    stubResizeObserver(800, 120);
    r(() => <NiftyDoiHeatmap rows={wideRows()} mode="d5" />);
    expect(screen.getByTestId("doi-heatmap")).toHaveAttribute("data-use-bands", "true");
    // 7 frames × 12 bands.
    expect(screen.getByTestId("doi-heatmap-canvas")).toHaveAttribute("data-cells", "84");
  });

  test("tall plot keeps per-strike rows", () => {
    stubResizeObserver(800, 300);
    r(() => <NiftyDoiHeatmap rows={wideRows()} mode="d5" />);
    expect(screen.getByTestId("doi-heatmap")).toHaveAttribute("data-use-bands", "false");
    expect(screen.getByTestId("doi-heatmap-canvas")).toHaveAttribute("data-cells", "147");
  });

  test("band cells sum the present strikes in each contiguous band", () => {
    const model = buildDoiHeatmap(wideRows(), { widthPts: 500 });
    const prepared = prepareDoiDisplay(model, "d5", true);
    expect(prepared.useBands).toBe(true);
    expect(prepared.rows).toHaveLength(12);
    expect(prepared.rows[0]).toMatchObject({ s0: 0, s1: 1, strike0: 10_000, strike1: 10_050 });
    expect(prepared.rows[11]).toMatchObject({ s0: 20, s1: 20, strike0: 11_000 });
    // Frame6 d5 ΔCE/strike = 600−100 = 500; band0 holds 2 strikes → 1000.
    expect(prepared.cells[6][0]).toBe(1_000);
    expect(prepared.cells[6][11]).toBe(500);
    expect(prepared.rowMax).toBe(1_000);
  });
});

describe("NiftyDoiHeatmap.paint helpers", () => {
  test("gradient uses sqrt stops over the DOI tokens with a token centre", () => {
    const css = doiHeatGradientCss(10_000);
    expect(css).toContain("linear-gradient(90deg");
    expect(css).toContain(`${alpha(DOI_CLOSED, 1)} 0.0%`);
    expect(css).toContain(`${BG} 50%`);
    expect(css).toContain(`${alpha(DOI_ADDED, 1)} 100.0%`);
  });

  test("heatPosForFrac sqrt-warps the legend position", () => {
    expect(heatPosForFrac(0)).toBe(0.5);
    expect(heatPosForFrac(1)).toBe(1);
    expect(heatPosForFrac(-1)).toBe(0);
    expect(heatPosForFrac(0.25)).toBe(0.75);
    expect(heatPosForFrac(-0.25)).toBe(0.25);
  });

  test("percentile tags escalate p75 → p90 → top5 → top1 → EXTREME", () => {
    const pct = [50, 75, 90, 95, 99, 100];
    expect(percentileTagFor(0, pct)).toBe("");
    expect(percentileTagFor(60, pct)).toBe("");
    expect(percentileTagFor(75, pct)).toBe("≥p75");
    expect(percentileTagFor(90, pct)).toBe("≥p90");
    expect(percentileTagFor(95, pct)).toBe("top 5%");
    expect(percentileTagFor(99, pct)).toBe("top 1%");
    expect(percentileTagFor(100, pct)).toBe("EXTREME");
  });
});

describe("NiftyDoiHeatmap playhead guide", () => {
  type RecEv =
    | { kind: "set"; prop: string; value: unknown }
    | { kind: "call"; name: string; args: unknown[] };
  function recordingCtx() {
    const events: RecEv[] = [];
    const store: Record<string, unknown> = {};
    const ctx = new Proxy(store, {
      get(t, p) {
        if (p in t) return t[p];
        if (p === "measureText") {
          return (text: string) => {
            events.push({ kind: "call", name: "measureText", args: [text] });
            return { width: String(text).length * 6 };
          };
        }
        if (typeof p === "string") {
          return (...args: unknown[]) => {
            events.push({ kind: "call", name: p, args });
          };
        }
        return undefined;
      },
      set(t, p, v) {
        t[String(p)] = v;
        events.push({ kind: "set", prop: String(p), value: v });
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
    return { ctx, events };
  }
  function paintWith(
    ctx: CanvasRenderingContext2D,
    rows: DoiTapeRow[],
    width: number,
    playheadIdx: number,
  ) {
    const canvas = {
      getContext: () => ctx,
      width: 0,
      height: 0,
      style: {},
    } as unknown as HTMLCanvasElement;
    const model = buildDoiHeatmap(rows);
    const prepared = prepareDoiDisplay(model, "d5", false);
    paintDoiHeatmap(canvas, {
      model,
      mode: "d5",
      prepared,
      width,
      height: 400,
      playheadIdx,
      callWalls: model.frames.map(() => 10_200),
      putWalls: model.frames.map(() => 10_000),
      hover: null,
    });
    return { model, prepared };
  }
  const spanRows = (): DoiTapeRow[] =>
    Array.from({ length: 12 }, (_, i) => ({
      t: isoAt(i),
      spot: 10_100 + i * 10,
      ce_oi: 0,
      pe_oi: 0,
      walls: { call: 10_200, put: 10_000 },
      chain: chainOf({ 10_000: [i * 10_000, 5_000], 10_100: [10_000, 0], 10_200: [0, 0] }),
    }));
  const accelRows = (): DoiTapeRow[] =>
    Array.from({ length: 12 }, (_, i) => ({
      t: isoAt(i),
      spot: 10_100 + i * 10,
      ce_oi: 0,
      pe_oi: 0,
      walls: { call: 10_200, put: 10_000 },
      chain: chainOf({ 10_000: [i * i * 1_000, 5_000], 10_100: [10_000, 0], 10_200: [0, 0] }),
    }));
  // CE tape-total drops 2M/frame from frame 6 → CALL_COVERING episode ending frame 10.
  const coveringRows = (): DoiTapeRow[] =>
    Array.from({ length: 12 }, (_, i) => ({
      t: isoAt(i),
      spot: 10_100 + i * 10,
      ce_oi: i < 6 ? 12_000_000 : 12_000_000 - (i - 5) * 2_000_000,
      pe_oi: 0,
      walls: { call: 10_200, put: 10_000 },
      chain: chainOf({ 10_000: [i * 10_000, 5_000], 10_100: [10_000, 0], 10_200: [0, 0] }),
    }));

  test("bold amber line + HH:MM pill drawn after extreme pills", () => {
    type Ev =
      | { kind: "set"; prop: string; value: unknown }
      | { kind: "call"; name: string; args: unknown[] };
    const events: Ev[] = [];
    const store: Record<string, unknown> = {};
    const ctx = new Proxy(store, {
      get(t, p) {
        if (p in t) return t[p];
        if (p === "measureText") {
          return (text: string) => {
            events.push({ kind: "call", name: "measureText", args: [text] });
            return { width: String(text).length * 6 };
          };
        }
        if (typeof p === "string") {
          return (...args: unknown[]) => {
            events.push({ kind: "call", name: p, args });
          };
        }
        return undefined;
      },
      set(t, p, v) {
        t[String(p)] = v;
        events.push({ kind: "set", prop: String(p), value: v });
        return true;
      },
    }) as unknown as CanvasRenderingContext2D;
    const canvas = {
      getContext: () => ctx,
      width: 0,
      height: 0,
      style: {},
    } as unknown as HTMLCanvasElement;
    const model = buildDoiHeatmap(fixtureRows());
    const prepared = prepareDoiDisplay(model, "d5", false);
    paintDoiHeatmap(canvas, {
      model,
      mode: "d5",
      prepared,
      width: 900,
      height: 400,
      playheadIdx: 4,
      callWalls: model.frames.map(() => 10_200),
      putWalls: model.frames.map(() => 10_000),
      hover: null,
    });
    const amber = alpha(PRIMARY, 0.95);
    const strokeIdx = events.findIndex(
      (e) => e.kind === "set" && e.prop === "strokeStyle" && e.value === amber,
    );
    expect(strokeIdx).toBeGreaterThanOrEqual(0);
    const lwIdx = events.findIndex(
      (e, i) => i > strokeIdx && e.kind === "set" && e.prop === "lineWidth" && e.value === 2,
    );
    expect(lwIdx).toBeGreaterThan(strokeIdx);
    expect(events.slice(lwIdx).some((e) => e.kind === "call" && e.name === "stroke")).toBe(true);
    // Frame 4 fixture time: isoAt(4) = 09:19.
    const tIdx = events.findIndex(
      (e) => e.kind === "call" && e.name === "fillText" && e.args[0] === "09:19",
    );
    expect(tIdx).toBeGreaterThan(strokeIdx);
    const fillSetsBefore = events
      .slice(0, tIdx)
      .filter((e) => e.kind === "set" && e.prop === "fillStyle");
    expect(fillSetsBefore.some((e) => e.kind === "set" && e.value === PRIMARY)).toBe(true);
    expect(fillSetsBefore[fillSetsBefore.length - 1]).toMatchObject({
      kind: "set",
      prop: "fillStyle",
      value: DOI_PILL_TEXT,
    });
    const exIdx = events.findIndex(
      (e) => e.kind === "call" && e.name === "fillText" && e.args[0] === "+10k",
    );
    if (exIdx >= 0) expect(tIdx).toBeGreaterThan(exIdx);
  });

  test("span-merged outlines: narrow cellW strokes spans only, no shadow", () => {
    const { ctx, events } = recordingCtx();
    paintWith(ctx, spanRows(), 120, 0);
    const rectCalls = events.filter((e) => e.kind === "call" && e.name === "rect").length;
    expect(rectCalls).toBeLessThanOrEqual(4);
    expect(events.some((e) => e.kind === "set" && e.prop === "shadowBlur")).toBe(false);
    expect(
      events.some(
        (e) => e.kind === "set" && e.prop === "strokeStyle" && e.value === alpha(BG, 0.85),
      ),
    ).toBe(true);
  });

  test("span glow present at wide cellW", () => {
    const { ctx, events } = recordingCtx();
    paintWith(ctx, spanRows(), 900, 0);
    expect(events.some((e) => e.kind === "set" && e.prop === "shadowBlur")).toBe(true);
    const rectCalls = events.filter((e) => e.kind === "call" && e.name === "rect").length;
    expect(rectCalls).toBeLessThanOrEqual(6);
  });

  test("narrow spans <12px get dark keyline only (no white inset)", () => {
    const { ctx, events } = recordingCtx();
    // Width 90: cellW = (80-56)/12 = 2px; the ≥60% run (frames 8–11) is one
    // span ≈6.5px wide < 12px, so only the dark span stroke is drawn.
    paintWith(ctx, accelRows(), 90, 0);
    const rectCalls = events.filter((e) => e.kind === "call" && e.name === "rect").length;
    expect(rectCalls).toBe(1);
    expect(events.some((e) => e.kind === "set" && e.prop === "shadowBlur")).toBe(false);
  });

  test("moment pill shifts clear of playhead pill at last frame", () => {
    const { ctx, events } = recordingCtx();
    paintWith(ctx, accelRows(), 900, 11);
    const mom = events.find(
      (e) => e.kind === "call" && e.name === "fillText" && String(e.args[0]).startsWith("Σ5m"),
    );
    const ph = events.find(
      (e) => e.kind === "call" && e.name === "fillText" && e.args[0] === "09:26",
    );
    expect(mom).toBeTruthy();
    expect(ph).toBeTruthy();
    if (!mom || !ph || mom.kind !== "call" || ph.kind !== "call") return;
    const momW = String(mom.args[0]).length * 6 + 12;
    const phW = 5 * 6 + 10;
    const separated =
      Math.abs(Number(mom.args[1]) - Number(ph.args[1])) >= (momW + phW) / 2 + 8 ||
      Math.abs(Number(mom.args[2]) - Number(ph.args[2])) >= (18 + 16) / 2 + 8;
    expect(separated).toBe(true);
  });

  test("wall backing rect precedes CW text; fonts >=12px; SPOT label drawn", () => {
    const { ctx, events } = recordingCtx();
    paintWith(ctx, fixtureRows(), 900, 4);
    const cwIdx = events.findIndex(
      (e) => e.kind === "call" && e.name === "fillText" && String(e.args[0]).startsWith("CW "),
    );
    expect(cwIdx).toBeGreaterThanOrEqual(0);
    let bgIdx = -1;
    events.forEach((e, i) => {
      if (i < cwIdx && e.kind === "set" && e.prop === "fillStyle" && e.value === BG) bgIdx = i;
    });
    expect(bgIdx).toBeGreaterThanOrEqual(0);
    expect(
      events.slice(bgIdx, cwIdx).some((e) => e.kind === "call" && e.name === "fill"),
    ).toBe(true);
    const fontPx = events
      .filter((e) => e.kind === "set" && e.prop === "font")
      .map((e) => {
        const m = /(\d+)px/.exec(String(e.kind === "set" ? e.value : ""));
        return m ? parseInt(m[1], 10) : 0;
      });
    expect(fontPx.length).toBeGreaterThan(0);
    expect(Math.min(...fontPx)).toBeGreaterThanOrEqual(12);
    expect(
      events.some((e) => e.kind === "call" && e.name === "fillText" && e.args[0] === "SPOT"),
    ).toBe(true);
    // SPOT label clears the +10k extreme pill rect (seeded avoidance, ≥8px).
    const spotEv = events.find(
      (e) => e.kind === "call" && e.name === "fillText" && e.args[0] === "SPOT",
    );
    const pillEv = events.find(
      (e) => e.kind === "call" && e.name === "fillText" && e.args[0] === "+10k",
    );
    if (spotEv?.kind === "call" && pillEv?.kind === "call") {
      const dx = Math.abs(Number(spotEv.args[1]) - Number(pillEv.args[1]));
      const dy = Math.abs(Number(spotEv.args[2]) - Number(pillEv.args[2]));
      expect(dx >= (30 + 36) / 2 + 8 || dy >= (16 + 19) / 2 + 8).toBe(true);
    }
  });

  test("wall labels draw before extreme diamonds (since-open, extreme on PW row)", () => {
    const { ctx, events } = recordingCtx();
    const canvas = {
      getContext: () => ctx,
      width: 0,
      height: 0,
      style: {},
    } as unknown as HTMLCanvasElement;
    const model = buildDoiHeatmap(spanRows());
    const prepared = prepareDoiDisplay(model, "since", false);
    paintDoiHeatmap(canvas, {
      model,
      mode: "since",
      prepared,
      width: 900,
      height: 400,
      playheadIdx: 0,
      callWalls: model.frames.map(() => 10_200),
      putWalls: model.frames.map(() => 10_000),
      hover: null,
    });
    const pwIdx = events.findIndex(
      (e) => e.kind === "call" && e.name === "fillText" && String(e.args[0]).startsWith("PW "),
    );
    expect(pwIdx).toBeGreaterThanOrEqual(0);
    let diamondIdx = -1;
    events.forEach((e, i) => {
      if (
        diamondIdx < 0 &&
        e.kind === "set" &&
        e.prop === "fillStyle" &&
        e.value === MARKER_BORDER &&
        events.slice(i + 1, i + 4).some((n) => n.kind === "call" && n.name === "fill")
      ) {
        diamondIdx = i;
      }
    });
    expect(diamondIdx).toBeGreaterThan(pwIdx);
  });

  test("diamond centre inside PW rect shifts left of the rect", () => {
    const { ctx, events } = recordingCtx();
    const canvas = {
      getContext: () => ctx,
      width: 0,
      height: 0,
      style: {},
    } as unknown as HTMLCanvasElement;
    const model = buildDoiHeatmap(spanRows());
    const prepared = prepareDoiDisplay(model, "since", false);
    paintDoiHeatmap(canvas, {
      model,
      mode: "since",
      prepared,
      width: 900,
      height: 400,
      playheadIdx: 0,
      callWalls: model.frames.map(() => 10_200),
      // Wall level whose y lands on the strike-10000 row centre (pw rect covers ◆).
      putWalls: model.frames.map(() => 10_033),
      hover: null,
    });
    const pwIdx = events.findIndex(
      (e) => e.kind === "call" && e.name === "fillText" && String(e.args[0]).startsWith("PW "),
    );
    expect(pwIdx).toBeGreaterThanOrEqual(0);
    // Diamond top vertex moveTo at (dx, rowCentreY-7); stub PW rect x0 = 828.
    const diaMove = events
      .slice(pwIdx)
      .find((e) => e.kind === "call" && e.name === "moveTo" && Math.abs(Number(e.args[1]) - 314) < 2);
    expect(diaMove).toBeTruthy();
    if (diaMove?.kind === "call") expect(Number(diaMove.args[0])).toBeLessThan(828);
  });

  test("SPOT label skipped when every candidate clashes; drawn at primary offset otherwise", () => {
    const g = doiGeom(900, 400, 3, 1, false);
    const input = {
      model: {
        frames: [{ index: 0, t: isoAt(0), spot: 10_100 }],
        strikes: [10_000, 10_100, 10_200],
      },
      playheadIdx: 0,
    } as unknown as DoiPaintInput;
    const blocked = recordingCtx();
    drawSpotLabel(blocked.ctx, g, input, [
      { x0: g.left, y0: g.top, x1: g.right, y1: g.bottom },
    ]);
    expect(
      blocked.events.some(
        (e) => e.kind === "call" && (e.name === "fillText" || e.name === "strokeText") && e.args[0] === "SPOT",
      ),
    ).toBe(false);
    const clear = recordingCtx();
    drawSpotLabel(clear.ctx, g, input, []);
    const spotEv = clear.events.find(
      (e) => e.kind === "call" && e.name === "fillText" && e.args[0] === "SPOT",
    );
    expect(spotEv).toBeTruthy();
    if (spotEv?.kind === "call") {
      // Primary offset (-34,-10) from spot point (473,195) in this geometry.
      expect(Number(spotEv.args[1])).toBeCloseTo(439, 0);
      expect(Number(spotEv.args[2])).toBeCloseTo(185, 0);
    }
  });

  test("callout leaders paint before extreme pill, boxes after", () => {
    const episodeRows = (): DoiTapeRow[] =>
      Array.from({ length: 12 }, (_, i) => ({
        t: isoAt(i),
        spot: 10_100 + i * 10,
        ce_oi: i < 6 ? 12_000_000 : 12_000_000 - (i - 5) * 2_000_000,
        pe_oi: 0,
        walls: { call: 10_200, put: 10_000 },
        chain: chainOf({ 10_000: [i * 10_000, 5_000], 10_100: [10_000, 0], 10_200: [0, 0] }),
      }));
    const { ctx, events } = recordingCtx();
    paintWith(ctx, episodeRows(), 900, 0);
    const flatSetIdx = events.findIndex(
      (e) => e.kind === "set" && e.prop === "strokeStyle" && e.value === DOI_AFTER_FLAT,
    );
    expect(flatSetIdx).toBeGreaterThanOrEqual(0);
    const leaderStrokeIdx = events.findIndex(
      (e, i) => i > flatSetIdx && e.kind === "call" && e.name === "stroke",
    );
    const pillIdx = events.findIndex(
      (e) => e.kind === "call" && e.name === "fillText" && e.args[0] === "+50k",
    );
    const boxIdx = events.findIndex(
      (e) => e.kind === "call" && e.name === "fillText" && e.args[0] === "CALL_COVERING 09:25",
    );
    expect(pillIdx).toBeGreaterThanOrEqual(0);
    expect(leaderStrokeIdx).toBeGreaterThanOrEqual(0);
    expect(leaderStrokeIdx).toBeLessThan(pillIdx);
    expect(boxIdx).toBeGreaterThan(pillIdx);
  });

  test("callout suppressed when seeded avoid rects block every placement; aftermath glyph still drawn", () => {
    const model = buildDoiHeatmap(coveringRows());
    const input = {
      model,
      mode: "d5",
      prepared: prepareDoiDisplay(model, "d5", false),
      width: 900,
      height: 400,
      playheadIdx: 10,
      callWalls: model.frames.map(() => 10_200),
      putWalls: model.frames.map(() => 10_000),
      hover: null,
    } as unknown as DoiPaintInput;
    const g = doiGeom(900, 400, 3, 12, false);
    const { ctx, events } = recordingCtx();
    // Whole-plot seed stands in for the seeded extreme/moment/wall rects
    // collectively blocking every candidate (an extreme pill alone is
    // ≤200×19 and cannot block the extended vertically-slid placements).
    const items = planEpisodeCallouts(ctx, g, input, [{ x0: g.left, y0: g.top, x1: g.right, y1: g.bottom }]);
    expect(items.length).toBeGreaterThan(0);
    expect(items.every((it) => it.pick === null)).toBe(true);
    drawCalloutLeaders(ctx, items);
    drawCalloutBoxes(ctx, items);
    // FLAT aftermath glyph ◆ still drawn; no box title painted over the seed.
    expect(
      events.some((e) => e.kind === "call" && e.name === "fillText" && e.args[0] === "◆"),
    ).toBe(true);
    expect(
      events.some(
        (e) => e.kind === "call" && e.name === "fillText" && String(e.args[0]).startsWith("CALL_COVERING"),
      ),
    ).toBe(false);
  });

  test("SPOT label never lands on a callout box (paint integration, playhead at episode end)", () => {
    const { ctx, events } = recordingCtx();
    const canvas = {
      getContext: () => ctx,
      width: 0,
      height: 0,
      style: {},
    } as unknown as HTMLCanvasElement;
    const model = buildDoiHeatmap(coveringRows());
    const prepared = prepareDoiDisplay(model, "d5", false);
    paintDoiHeatmap(canvas, {
      model,
      mode: "d5",
      prepared,
      width: 500,
      height: 400,
      playheadIdx: 10,
      // Mid-plot walls keep tier-0 box clear of wall rects so it sits under the spot point.
      callWalls: model.frames.map(() => 10_100),
      putWalls: model.frames.map(() => 10_100),
      hover: null,
    });
    const titleEv = events.find(
      (e) => e.kind === "call" && e.name === "fillText" && e.args[0] === "CALL_COVERING 09:25",
    );
    expect(titleEv).toBeTruthy();
    const pillEv = events.find(
      (e) => e.kind === "call" && e.name === "fillText" && e.args[0] === "+50k",
    );
    expect(pillEv).toBeTruthy();
    const spotEv = events.find(
      (e) => e.kind === "call" && e.name === "fillText" && e.args[0] === "SPOT",
    );
    if (titleEv?.kind === "call" && spotEv?.kind === "call") {
      // Box centre: title at (ccx, ccy-7); mock measureText w=126 ("CALL_COVERING 09:25"=19 chars).
      const ccx = Number(titleEv.args[1]);
      const ccy = Number(titleEv.args[2]) + 7;
      const dx = Math.abs(Number(spotEv.args[1]) - ccx);
      const dy = Math.abs(Number(spotEv.args[2]) - ccy);
      expect(
        dx >= (30 + 126) / 2 + 8 || dy >= (16 + 34) / 2 + 8,
        `SPOT at ${spotEv.args[1]},${spotEv.args[2]} vs box centre ${ccx},${ccy}`,
      ).toBe(true);
    }
  });
});
