// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { typeSize } from "../typography";
import { SegmentedControl } from "./SegmentedControl";

describe("SegmentedControl — view switch", () => {
  test("renders every item and one shared track", () => {
    render(() => <SegmentedControl data={["a", "b"]} defaultValue="a" data-testid="seg" />);
    const track = screen.getByTestId("seg");
    expect(track).toHaveAttribute("role", "group");
    expect(track.querySelectorAll("button")).toHaveLength(2);
  });

  test("the track is a 6px bordered rail and items are 4px", () => {
    render(() => <SegmentedControl data={["a", "b"]} data-testid="seg2" />);
    const track = screen.getByTestId("seg2");
    const item = track.querySelector("button") as HTMLButtonElement;
    expect(track.style.borderRadius).toBe("6px");
    expect(track.style.borderWidth).toBe("1px");
    expect(track.style.borderStyle).toBe("solid");
    expect(track.style.borderColor).toBe("var(--color-fin-border-control)");
    expect(item.style.borderRadius).toBe("4px");
    expect(item.style.height).toBe("24px");
  });

  test("the active item carries the shared selected wash + ink, the others do not", () => {
    render(() => <SegmentedControl value="b" data={["a", "b"]} data-testid="seg3" />);
    const [a, b] = [...screen.getByTestId("seg3").querySelectorAll("button")] as HTMLButtonElement[];
    expect(a).toHaveAttribute("aria-pressed", "false");
    expect(a.className).not.toContain("bg-fin-primary/12");
    expect(a.className).toContain("border-transparent");
    expect(b).toHaveAttribute("aria-pressed", "true");
    expect(b.className).toContain("bg-fin-primary/12");
    expect(b.className).toContain("text-fin-primary");
    expect(b.className).toContain("border-fin-primary/40");
  });

  test("selected is a fill while focus is a ring: the active chip has no resting ring", () => {
    render(() => <SegmentedControl value="b" data={["a", "b"]} data-testid="seg-marker" />);
    const [a, b] = [...screen.getByTestId("seg-marker").querySelectorAll("button")] as HTMLButtonElement[];
    expect(b.className.split(" ").filter((c) => c.startsWith("ring-"))).toEqual([]);
    expect(b.className).toContain("focus-visible:ring-[var(--color-fin-state-focus)]");
    expect(b.className).toContain("focus-visible:ring-inset");
    expect(a.className).toContain("focus-visible:ring-[var(--color-fin-state-focus)]");
    expect(a.className).not.toContain("bg-fin-primary/12");
  });

  test("F11: hover uses a wash, never the selected pill's amber", () => {
    render(() => <SegmentedControl value="b" data={["a", "b"]} data-testid="seg-hover" />);
    const [a, b] = [...screen.getByTestId("seg-hover").querySelectorAll("button")] as HTMLButtonElement[];
    expect(a.className).toContain("text-fin-text-muted");
    expect(a.className).toContain("hover:bg-fin-surface-alt/60");
    expect(a.className).not.toContain("hover:text-fin-text");
    expect(a.className).not.toContain("hover:bg-fin-primary");
    expect(b.className).toContain("bg-fin-primary/12");
    expect(b.className).toContain("text-fin-primary");
  });

  test("an uncontrolled selection moves aria-pressed after a click", () => {
    render(() => <SegmentedControl data={["a", "b"]} defaultValue="a" data-testid="seg4" />);
    const b = screen.getByRole("button", { name: "b" });
    expect(b).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(b);
    expect(b).toHaveAttribute("aria-pressed", "true");
  });

  test("reports the clicked value through onChange", () => {
    const onChange = vi.fn();
    render(() => <SegmentedControl data={["a", "b"]} onChange={onChange} data-testid="seg5" />);
    fireEvent.click(screen.getByRole("button", { name: "b" }));
    expect(onChange).toHaveBeenCalledWith("b");
  });

  test("object items forward their own data-testid to the rendered button", () => {
    render(() => (
      <SegmentedControl
        data={[
          { value: "monitor", label: "Monitor", testId: "view-monitor" },
          { value: "desk", label: "Desk", testId: "view-desk" },
          { value: "plain", label: "Plain" },
        ]}
        data-testid="seg-items"
      />
    ));
    const track = screen.getByTestId("seg-items");
    expect(within(track).getByTestId("view-monitor")).toHaveTextContent("Monitor");
    expect(within(track).getByTestId("view-desk")).toHaveTextContent("Desk");
    // Items without a testId stay anonymous: the track id is not copied down.
    expect(track.querySelectorAll("[data-testid]")).toHaveLength(2);
  });

  test("a disabled item does not switch the view", () => {
    const onChange = vi.fn();
    render(() => (
      <SegmentedControl data={[{ value: "a", label: "Alpha" }, { value: "b", label: "Beta", disabled: true }]} onChange={onChange} data-testid="seg6" />
    ));
    fireEvent.click(screen.getByRole("button", { name: "Beta" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  test("re-reads data after mount", () => {
    const [data, setData] = createSignal<string[]>(["a", "b"]);
    render(() => <SegmentedControl data={data()} data-testid="seg7" />);
    expect(screen.getAllByRole("button")).toHaveLength(2);
    setData(["a", "b", "c"]);
    expect(screen.getAllByRole("button")).toHaveLength(3);
  });

  test("labels stay at or above the 11px legibility floor in every size", () => {
    const sizes = ["xs", "sm", "md", "lg", "xl"] as const;
    for (const size of sizes) {
      render(() => <SegmentedControl data={["alpha", "beta"]} size={size} data-testid={`floor-${size}`} />);
    }
    for (const size of sizes) {
      const buttons = screen.getByTestId(`floor-${size}`).querySelectorAll("button");
      expect(buttons).toHaveLength(2);
      for (const button of buttons) {
        const px = parseFloat((button as HTMLButtonElement).style.fontSize);
        expect(px, `${size} label font size`).toBeGreaterThanOrEqual(typeSize("micro"));
      }
    }
  });

  test("renders every option of a four-item view toggle", () => {
    render(() => <SegmentedControl data={["NIFTY", "SENSEX", "Chart", "Depth"]} data-testid="seg-four" />);
    const track = screen.getByTestId("seg-four");
    expect([...track.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "NIFTY",
      "SENSEX",
      "Chart",
      "Depth",
    ]);
  });
});

/** happy-dom has no layout engine; feed the overflow read explicit metrics. */
function setScrollMetrics(
  el: HTMLElement,
  scrollWidth: number,
  clientWidth: number,
  scrollLeft = 0,
) {
  Object.defineProperty(el, "scrollWidth", { configurable: true, value: scrollWidth });
  Object.defineProperty(el, "clientWidth", { configurable: true, value: clientWidth });
  Object.defineProperty(el, "scrollLeft", {
    configurable: true,
    writable: true,
    value: scrollLeft,
  });
  window.dispatchEvent(new Event("resize"));
}

const FIVE_TABS = ["Table", "Vis", "Movers", "Deep Value", "Sections"];
const SCROLL_OWNER = /(?:^|\s)overflow-x-(?:auto|scroll)(?:\s|$)/;

describe("SegmentedControl — opt-in horizontal scroll", () => {
  test("a default caller keeps the clipping rail and equal flex items", () => {
    render(() => <SegmentedControl data={FIVE_TABS} data-testid="seg-default" />);
    const track = screen.getByTestId("seg-default");
    expect(track.className).toContain("overflow-hidden");
    expect(track.className).not.toMatch(SCROLL_OWNER);
    expect((track.querySelector("button") as HTMLElement).className).toContain("flex-1");
    expect(screen.queryByRole("button", { name: "Scroll tabs" })).not.toBeInTheDocument();
  });

  test("scrollable makes the rail the single scroll owner and stops label shrink", () => {
    render(() => <SegmentedControl data={FIVE_TABS} scrollable data-testid="seg-scroll" />);
    const track = screen.getByTestId("seg-scroll");
    expect(track.className).toMatch(SCROLL_OWNER);
    expect(track.className).not.toContain("overflow-hidden");
    expect([...track.querySelectorAll("button")].map((b) => b.textContent)).toEqual(FIVE_TABS);
    for (const button of track.querySelectorAll("button")) {
      expect(button.className, button.textContent ?? "").toContain("min-w-max");
    }
    const wrapper = track.parentElement!;
    expect(wrapper.className).not.toMatch(SCROLL_OWNER);
    const owners = [...wrapper.querySelectorAll<HTMLElement>("*")].filter((el) =>
      SCROLL_OWNER.test(el.className),
    );
    expect(owners).toEqual([track]);
    // Resting scroll positions MUST snap to chip seams (mandatory): with the
    // snapport inset by the unconditional left padding, the resting chip
    // always starts clear of the left gutter, never clipped mid-word at the
    // track's left edge after scrolling.
    expect(track.style.getPropertyValue("scroll-snap-type")).toBe("x mandatory");
    for (const button of track.querySelectorAll("button")) {
      expect(button.className, button.textContent ?? "").toContain("snap-start");
    }
  });

  test("the cue hides at the real content end even while its own gutter narrows the track", () => {
    render(() => (
      <SegmentedControl
        data={FIVE_TABS}
        scrollable
        scrollLabel="Scroll tabs"
        data-testid="seg-gutter"
      />
    ));
    const track = screen.getByTestId("seg-gutter");
    const cueShown = () => screen.queryAllByRole("button", { name: "Scroll tabs" }).length > 0;
    // Emulate the real layout coupling: a shown cue occupies a 32px margin,
    // so the track is that much narrower while it is visible.
    Object.defineProperty(track, "scrollWidth", { configurable: true, value: 205 });
    Object.defineProperty(track, "scrollLeft", { configurable: true, writable: true, value: 0 });
    Object.defineProperty(track, "clientWidth", {
      configurable: true,
      get: () => 200 - (cueShown() ? 32 : 0),
    });

    fireEvent.scroll(track);
    expect(cueShown()).toBe(true);

    // scrolled to the end of the unguttered width (5 + 200 >= 205).
    track.scrollLeft = 5;
    fireEvent.scroll(track);
    // Measured against the width the track would have without the gutter, the
    // cue is no longer needed - the old code measured 168px and kept it shown.
    expect(cueShown()).toBe(false);
    fireEvent.scroll(track);
    expect(cueShown()).toBe(false);
  });

  test("one cue appears only while a clipped label still has unseen content", () => {
    render(() => (
      <SegmentedControl
        data={FIVE_TABS}
        scrollable
        scrollLabel="Scroll tabs"
        data-testid="seg-cue"
      />
    ));
    const track = screen.getByTestId("seg-cue");
    setScrollMetrics(track, 329, 329);
    expect(screen.queryByRole("button", { name: "Scroll tabs" })).not.toBeInTheDocument();

    setScrollMetrics(track, 329, 120);
    expect(screen.getAllByRole("button", { name: "Scroll tabs" })).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Scroll tabs" })).toBeVisible();
  });

  test("the cue advances the scroll owner and retires at the end", () => {
    render(() => (
      <SegmentedControl
        data={FIVE_TABS}
        scrollable
        scrollLabel="Scroll tabs"
        data-testid="seg-advance"
      />
    ));
    const track = screen.getByTestId("seg-advance");
    setScrollMetrics(track, 400, 120);
    const cue = screen.getByRole("button", { name: "Scroll tabs" });
    expect(cue).toHaveAttribute("tabindex", "-1");
    fireEvent.click(cue);
    expect(track.scrollLeft).toBe(120);

    setScrollMetrics(track, 400, 120, 280);
    expect(screen.queryByRole("button", { name: "Scroll tabs" })).not.toBeInTheDocument();
  });

  test("a left cue appears after scrolling and walks the rail back to the start", () => {
    render(() => (
      <SegmentedControl
        data={FIVE_TABS}
        scrollable
        scrollLabel="Scroll tabs"
        data-testid="seg-back"
      />
    ));
    const track = screen.getByTestId("seg-back");
    setScrollMetrics(track, 400, 120, 200);

    const left = screen.getByRole("button", { name: "Scroll tabs left" });
    expect(left).toBeVisible();
    expect(left).toHaveAttribute("tabindex", "-1");
    // While the left cue shows, the wrapper carries a real 32px layout
    // gutter and the chevron renders in it — no fade overlays any chip.
    expect(track.parentElement?.style.marginLeft).toBe("32px");
    // No left padding reserve on the track itself (only the base 2px track pad).
    expect(track.style.getPropertyValue("padding-left")).toBe("2px");
    fireEvent.click(left);
    expect(track.scrollLeft).toBe(80);

    setScrollMetrics(track, 400, 120, 0);
    expect(screen.queryByRole("button", { name: "Scroll tabs left" })).not.toBeInTheDocument();
    expect(track.parentElement?.style.marginLeft).toBe("0px");
    expect(screen.getByRole("button", { name: "Scroll tabs" })).toBeVisible();
  });

  test("no left cue within snap tolerance of the start, so the gutter never covers the first chip", () => {
    render(() => (
      <SegmentedControl
        data={FIVE_TABS}
        scrollable
        scrollLabel="Scroll tabs"
        data-testid="seg-left-tolerance"
      />
    ));
    const track = screen.getByTestId("seg-left-tolerance");
    // Reveal-active lands the track a few px in (first chip's border+padding
    // offset); that resting seam must not summon the 32px gutter ahead of the
    // first chip's label start.
    setScrollMetrics(track, 400, 120, 3);
    expect(screen.queryByRole("button", { name: "Scroll tabs left" })).not.toBeInTheDocument();
    expect(track.parentElement?.style.marginLeft).toBe("0px");
    setScrollMetrics(track, 400, 120, 9);
    expect(screen.getByRole("button", { name: "Scroll tabs left" })).toBeVisible();
    expect(track.parentElement?.style.marginLeft).toBe("32px");
  });

  test("no left cue when the FIRST chip is active, even scrolled past tolerance", () => {
    render(() => (
      <SegmentedControl
        value="Table"
        data={FIVE_TABS}
        scrollable
        scrollLabel="Scroll tabs"
        data-testid="seg-first-active"
      />
    ));
    const track = screen.getByTestId("seg-first-active");
    // Scrolled well past the tolerance: a later active chip would show the
    // cue+gutter, but the first chip rests at scroll start by construction.
    setScrollMetrics(track, 400, 120, 200);
    expect(screen.queryByRole("button", { name: "Scroll tabs left" })).not.toBeInTheDocument();
    expect(track.parentElement?.style.marginLeft).toBe("0px");
  });

  test("F4: a static chip rail re-measures after layout and stays bounded to its parent", async () => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    try {
      render(() => (
        <SegmentedControl
          data={FIVE_TABS}
          scrollable
          scrollLabel="Scroll tabs"
          data-testid="seg-static"
        />
      ));
      await Promise.resolve();
      const track = screen.getByTestId("seg-static");
      // happy-dom has no layout: the first measurement sees 0 metrics; the real
      // overflow only exists after the chips lay out on the next frame.
      Object.defineProperty(track, "scrollWidth", { configurable: true, value: 400 });
      Object.defineProperty(track, "clientWidth", { configurable: true, value: 120 });
      Object.defineProperty(track, "scrollLeft", { configurable: true, writable: true, value: 0 });
      for (const cb of frames) cb(0);

      expect(frames.length).toBeGreaterThan(0);
      expect(screen.getAllByRole("button", { name: "Scroll tabs" })).toHaveLength(1);
      expect(track.parentElement!.className).toContain("max-w-full");
    } finally {
      raf.mockRestore();
    }
  });

  test("keeps group semantics and aria-pressed while scrollable", () => {
    render(() => (
      <SegmentedControl
        value="Movers"
        data={FIVE_TABS}
        scrollable
        scrollLabel="Scroll tabs"
        data-testid="seg-aria"
      />
    ));
    const track = screen.getByTestId("seg-aria");
    expect(track).toHaveAttribute("role", "group");
    const movers = within(track).getByRole("button", { name: "Movers" });
    expect(movers).toHaveAttribute("aria-pressed", "true");
    const sections = within(track).getByRole("button", { name: "Sections" });
    expect(sections).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(sections);
    expect(sections).toHaveAttribute("aria-pressed", "false");
  });
});

/** happy-dom has no layout; give each chip the box it would have in Chromium. */
function setButtonBox(button: Element, offsetLeft: number, offsetWidth: number) {
  Object.defineProperty(button, "offsetLeft", { configurable: true, value: offsetLeft });
  Object.defineProperty(button, "offsetWidth", { configurable: true, value: offsetWidth });
}

/** Narrow rail: "All" fits at the left; later chips reach past the cue band. */
const FIVE_BOXES = [
  [2, 36],
  [40, 130],
  [172, 130],
  [304, 130],
  [436, 80],
] as const;

function seedFiveBoxes(track: HTMLElement) {
  FIVE_BOXES.forEach(([left, width], index) =>
    setButtonBox(track.querySelectorAll("button")[index]!, left, width),
  );
}

/** Capture the rAF callbacks so layout-dependent work can run after metrics are seeded. */
function withFramedLayout<T>(run: (frames: FrameRequestCallback[]) => T): T {
  const frames: FrameRequestCallback[] = [];
  const raf = vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
    frames.push(cb);
    return frames.length;
  });
  try {
    return run(frames);
  } finally {
    raf.mockRestore();
  }
}

describe("SegmentedControl — scrollable track reveals the active chip", () => {
  test("a value set before mount scrolls only the track, never an ancestor or the window", () => {
    withFramedLayout((frames) => {
      render(() => (
        <SegmentedControl
          value="Sections"
          data={FIVE_TABS}
          scrollable
          scrollLabel="Scroll tabs"
          data-testid="seg-reveal-initial"
        />
      ));
      const track = screen.getByTestId("seg-reveal-initial");
      setScrollMetrics(track, 500, 120);
      seedFiveBoxes(track);
      for (const cb of frames) cb(0);

      const active = within(track).getByRole("button", { name: "Sections" });
      expect(track.scrollLeft).toBeGreaterThan(0);
      expect(active.offsetLeft).toBeGreaterThanOrEqual(track.scrollLeft);
      expect(active.offsetLeft + active.offsetWidth).toBeLessThanOrEqual(
        track.scrollLeft + track.clientWidth,
      );
      expect(window.scrollX).toBe(0);
      expect(track.parentElement!.scrollLeft).toBe(0);
    });
  });

  test("a scrolled rail rests on a chip seam clear of the gutter chevron, never mid-label", () => {
    withFramedLayout((frames) => {
      render(() => (
        <SegmentedControl
          value="Sections"
          data={FIVE_TABS}
          scrollable
          scrollLabel="Scroll tabs"
          data-testid="seg-reveal-seam"
        />
      ));
      const track = screen.getByTestId("seg-reveal-seam");
      setScrollMetrics(track, 500, 120);
      seedFiveBoxes(track);
      for (const cb of frames) cb(0);

      const seams = [...track.querySelectorAll("button")].map(
        (chip) => (chip as HTMLElement).offsetLeft,
      );
      expect(track.scrollLeft).toBeGreaterThan(0);
      expect(
        seams.includes(track.scrollLeft),
        `scrollLeft ${track.scrollLeft} must land on a chip boundary, not inside a label`,
      ).toBe(true);
      // The left chevron lives in the layout gutter left of the track, so
      // the seam-resting chip is whole and uncovered.
      expect(track.parentElement?.style.marginLeft).toBe("32px");
    });
  });

  test("a value changed after mount is revealed on the next frame", () => {
    withFramedLayout((frames) => {
      render(() => (
        <SegmentedControl
          data={FIVE_TABS}
          defaultValue="Table"
          scrollable
          scrollLabel="Scroll tabs"
          data-testid="seg-reveal-change"
        />
      ));
      const track = screen.getByTestId("seg-reveal-change");
      setScrollMetrics(track, 500, 120);
      seedFiveBoxes(track);
      for (const cb of frames) cb(0);
      expect(track.scrollLeft).toBe(0);

      fireEvent.click(within(track).getByRole("button", { name: "Sections" }));
      expect(frames.length).toBeGreaterThan(1);
      for (const cb of frames.slice(1)) cb(0);

      const active = within(track).getByRole("button", { name: "Sections" });
      expect(track.scrollLeft).toBeGreaterThan(0);
      expect(active.offsetLeft + active.offsetWidth).toBeLessThanOrEqual(
        track.scrollLeft + track.clientWidth,
      );
      expect(window.scrollX).toBe(0);
    });
  });

  test("the initial first chip leaves the rail untouched", () => {
    withFramedLayout((frames) => {
      render(() => (
        <SegmentedControl
          value="Table"
          data={FIVE_TABS}
          scrollable
          scrollLabel="Scroll tabs"
          data-testid="seg-reveal-first"
        />
      ));
      const track = screen.getByTestId("seg-reveal-first");
      setScrollMetrics(track, 500, 120);
      seedFiveBoxes(track);
      for (const cb of frames) cb(0);
      expect(track.scrollLeft).toBe(0);
    });
  });

  test("a scrolled rail revealing the first chip lands at scrollLeft 0 with no left cue", () => {
    withFramedLayout((frames) => {
      render(() => (
        <SegmentedControl
          value="Table"
          data={FIVE_TABS}
          scrollable
          scrollLabel="Scroll tabs"
          data-testid="seg-reveal-first-back"
        />
      ));
      const track = screen.getByTestId("seg-reveal-first-back");
      setScrollMetrics(track, 500, 120, 60);
      seedFiveBoxes(track);
      for (const cb of frames) cb(0);
      // First chip rests flush at the track edge: exactly 0, not its seam
      // offset, so no left cue/gutter is invoked over its label.
      expect(track.scrollLeft).toBe(0);
      expect(screen.queryByRole("button", { name: "Scroll tabs left" })).not.toBeInTheDocument();
      expect(track.parentElement?.style.marginLeft).toBe("0px");
    });
  });

  test("the active tab label stays inside the track, clear of the right gutter", () => {
    withFramedLayout((frames) => {
      render(() => (
        <SegmentedControl
          value="vis-5"
          data={Array.from({ length: 11 }, (_, i) => `vis-${i}`)}
          scrollable
          scrollLabel="Scroll tabs"
          data-testid="seg-reveal-cue"
        />
      ));
      const track = screen.getByTestId("seg-reveal-cue");
      setScrollMetrics(track, 780, 265);
      for (let i = 0; i < 11; i += 1) setButtonBox(track.querySelectorAll("button")[i]!, i * 70, 66);
      for (const cb of frames) cb(0);

      const active = within(track).getByRole("button", { name: "vis-5" });
      // The right chevron lives in a layout gutter outside the track, so the
      // selected label only has to end inside the track itself.
      expect(active.offsetLeft + active.offsetWidth - track.scrollLeft).toBeLessThanOrEqual(
        track.clientWidth,
      );
      expect(track.parentElement?.style.marginRight).toBe("32px");
      expect(screen.getAllByRole("button", { name: "Scroll tabs" })).toHaveLength(1);
      expect(window.scrollX).toBe(0);
    });
  });
});

describe("SegmentedControl — keyboard model", () => {
  test("keeps one roving tab stop: the selected item", () => {
    render(() => <SegmentedControl data={["a", "b", "c"]} defaultValue="b" />);
    const [a, b, c] = ["a", "b", "c"].map((name) => screen.getByRole("button", { name }));
    expect(a.tabIndex).toBe(-1);
    expect(b.tabIndex).toBe(0);
    expect(c.tabIndex).toBe(-1);
  });

  test("falls back to the first enabled item when nothing is selected", () => {
    render(() => <SegmentedControl data={["a", "b"]} />);
    expect(screen.getByRole("button", { name: "a" }).tabIndex).toBe(0);
    expect(screen.getByRole("button", { name: "b" }).tabIndex).toBe(-1);
  });

  test("arrow keys move focus without selecting, Home/End jump to the ends", () => {
    render(() => <SegmentedControl data={["a", "b", "c"]} defaultValue="a" />);
    const [a, b, c] = ["a", "b", "c"].map((name) => screen.getByRole("button", { name }));

    a.focus();
    fireEvent.keyDown(a, { key: "ArrowRight" });
    expect(document.activeElement).toBe(b);
    expect(b).toHaveAttribute("aria-pressed", "false");

    fireEvent.keyDown(b, { key: "End" });
    expect(document.activeElement).toBe(c);
    fireEvent.keyDown(c, { key: "Home" });
    expect(document.activeElement).toBe(a);
    expect(a).toHaveAttribute("aria-pressed", "true");
  });

  test("skips disabled items when moving focus", () => {
    render(() => <SegmentedControl data={["a", "b", "c"]} defaultValue="a" />);
    const b = screen.getByRole("button", { name: "b" }) as HTMLButtonElement;
    b.disabled = true;
    const a = screen.getByRole("button", { name: "a" });
    a.focus();
    fireEvent.keyDown(a, { key: "ArrowRight" });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "c" }));
  });
});
