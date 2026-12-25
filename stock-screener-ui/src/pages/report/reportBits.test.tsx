// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, describe, expect, it } from "vitest";
import { createSignal } from "solid-js";
import { TYPE_CLASS, TYPE_SCALE } from "@/ui";
import { LiveTapeDisclosure, LocalCompactPanel, LocalCompactStat } from "./reportBits";

const bodyOf = (root: HTMLElement) =>
  root.querySelector<HTMLElement>("[data-compact-card-content]");

afterEach(cleanup);

describe("LocalCompactPanel", () => {
  it("emits the body attribute that fill-height callers target", () => {
    // NiftyChartPanel styles its content via
    // `[&_[data-compact-card-content]]:flex-1`, so the attribute must exist or
    // the selector silently matches nothing.
    const { container } = render(() => (
      <LocalCompactPanel title="chart" testId="panel">
        <div />
      </LocalCompactPanel>
    ));

    expect(bodyOf(container)).not.toBeNull();
  });

  it("lets the body own the leftover height so a fill child is not clipped", () => {
    const { container } = render(() => (
      <LocalCompactPanel title="chart" testId="panel">
        <div data-testid="filler" />
      </LocalCompactPanel>
    ));

    const body = bodyOf(container)!;
    // Without flex-1 the body shrinks to its content, which collapsed the
    // NIFTY chart to 30px inside a 300px panel.
    expect(body.className).toContain("flex-1");
    expect(body.className).toContain("min-h-0");
  });

});

describe("LocalCompactStat", () => {
  it("keeps the testid and renders label and value", () => {
    render(() => <LocalCompactStat testId="stat" label="Straddle" value="112.4" />);
    const cell = screen.getByTestId("stat");
    expect(cell).toHaveTextContent("Straddle");
    expect(cell).toHaveTextContent("112.4");
  });
});

describe("LiveTapeDisclosure", () => {
  it("preserves testids, ARIA and collapse behaviour with a 14px section label", () => {
    render(() => (
      <LiveTapeDisclosure open={false} onToggle={() => {}} testId="disc" label="FLOW WINDOWS">
        <div data-testid="band" />
      </LiveTapeDisclosure>
    ));

    const toggle = screen.getByTestId("nifty-live-tape-toggle");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveTextContent("FLOW WINDOWS");
    expect(screen.getByTestId("nifty-live-tape-chevron")).toHaveAttribute("aria-hidden", "true");

    const content = screen.getByTestId("nifty-live-tape-content");
    expect(content.id).toBeTruthy();
    expect(toggle).toHaveAttribute("aria-controls", content.id);
    expect(content.style.display).toBe("none");
    expect(screen.getByTestId("band")).toBeInTheDocument();

  });

  it("gives each mounted instance a unique content id that its own toggle controls", () => {
    render(() => (
      <>
        <LiveTapeDisclosure open={false} onToggle={() => {}} testId="disc-a" label="FLOW WINDOWS">
          <div data-testid="band-a" />
        </LiveTapeDisclosure>
        <LiveTapeDisclosure open={true} onToggle={() => {}} testId="disc-b" label="LIVE TAPE">
          <div data-testid="band-b" />
        </LiveTapeDisclosure>
      </>
    ));

    const discA = screen.getByTestId("disc-a");
    const discB = screen.getByTestId("disc-b");
    const toggleA = within(discA).getByTestId("nifty-live-tape-toggle");
    const toggleB = within(discB).getByTestId("nifty-live-tape-toggle");
    const contentA = within(discA).getByTestId("nifty-live-tape-content");
    const contentB = within(discB).getByTestId("nifty-live-tape-content");

    expect(contentA.id).toBeTruthy();
    expect(contentB.id).toBeTruthy();
    expect(contentA.id).not.toBe(contentB.id);
    expect(contentA.id).not.toBe("nifty-live-tape-content");
    expect(contentB.id).not.toBe("nifty-live-tape-content");
    // Each toggle points at its own region, never the sibling's shared id.
    expect(toggleA).toHaveAttribute("aria-controls", contentA.id);
    expect(toggleB).toHaveAttribute("aria-controls", contentB.id);
    expect(toggleA).not.toHaveAttribute("aria-controls", contentB.id);
    expect(toggleB).not.toHaveAttribute("aria-controls", contentA.id);
  });

  it("toggles the same content without unmounting it", () => {
    const [open, setOpen] = createSignal(false);
    render(() => (
      <LiveTapeDisclosure open={open()} onToggle={() => setOpen((v) => !v)} label="LIVE TAPE">
        <div data-testid="band" />
      </LiveTapeDisclosure>
    ));

    fireEvent.click(screen.getByTestId("nifty-live-tape-toggle"));
    expect(screen.getByTestId("nifty-live-tape-toggle")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("nifty-live-tape-content").style.display).toBe("flex");
    expect(screen.getByTestId("band")).toBeInTheDocument();
  });
});

describe("reportBits type contract", () => {
  it("uses only shared scale tokens and never crosses below the 12px floor", () => {
    const source = readFileSync(resolve(process.cwd(), "src/pages/report/reportBits.tsx"), "utf8");
    const scale = Object.values(TYPE_CLASS);
    const used = [...source.matchAll(/\btext-ui-[a-z]+/g)].map((m) => m[0]);
    expect(used.length).toBeGreaterThan(0);
    for (const cls of new Set(used)) {
      expect(scale, cls).toContain(cls);
    }
    const literals = [...source.matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)].map((m) => Number(m[1]));
    expect(literals.filter((px) => px < TYPE_SCALE.micro.size)).toEqual([]);
  });
});
