// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { render, screen } from "@solidjs/testing-library";
import * as palette from "../palette";
import { TYPE_SCALE, typeSize } from "../typography";
import { RingProgress } from "./RingProgress";

const arc = (ring: HTMLElement, index = 0) =>
  ring.querySelector("svg")!.querySelectorAll("circle")[index + 1] as SVGCircleElement;

describe("RingProgress", () => {
  test("exposes determinate progress semantics and clamps the reported value", () => {
    render(() => (
      <>
        <RingProgress value={42} data-testid="mid" />
        <RingProgress value={140} data-testid="high" />
        <RingProgress value={-20} data-testid="low" />
      </>
    ));

    for (const [id, value] of [["mid", "42"], ["high", "100"], ["low", "0"]] as const) {
      const ring = screen.getByTestId(id);
      expect(ring).toHaveAttribute("role", "progressbar");
      expect(ring).toHaveAttribute("aria-valuemin", "0");
      expect(ring).toHaveAttribute("aria-valuemax", "100");
      expect(ring).toHaveAttribute("aria-valuenow", value);
    }
  });

  test("names itself 'Progress' by default and uses a supplied string label as the accessible name", () => {
    render(() => (
      <>
        <RingProgress value={42} data-testid="default-name" />
        <RingProgress value={42} label="Download progress" data-testid="string-name" />
        <RingProgress value={42} label={<span>12 of 24</span>} data-testid="element-name" />
      </>
    ));

    expect(screen.getByTestId("default-name")).toHaveAccessibleName("Progress");
    expect(screen.getByTestId("string-name")).toHaveAccessibleName("Download progress");
    expect(screen.getByTestId("string-name")).toHaveAttribute("role", "progressbar");
    // Only a string can name a progressbar; a decorative node falls back.
    expect(screen.getByTestId("element-name")).toHaveAccessibleName("Progress");
  });

  test("draws the arc as a share of the circumference with a 12 o'clock start", () => {
    render(() => <RingProgress value={25} size={100} thickness={8} data-testid="ring" />);

    const ring = screen.getByTestId("ring");
    const progressArc = arc(ring);
    const circumference = 2 * Math.PI * Number(progressArc.getAttribute("r"));
    const [arcLength, dashLength] = (progressArc.getAttribute("stroke-dasharray") ?? "").split(" ").map(Number);

    expect(arcLength).toBeCloseTo(circumference * 0.25, 2);
    expect(dashLength).toBeCloseTo(circumference, 2);
    expect(progressArc.getAttribute("stroke-dashoffset")).toBe("0");
    expect(progressArc.getAttribute("transform")).toBe("rotate(-90 50 50)");
  });

  test("stacks sections into consecutive arcs and reports their total", () => {
    render(() => (
      <RingProgress
        size={100}
        thickness={8}
        sections={[{ value: 60, color: "success" }, { value: 40, color: "warning" }]}
        data-testid="ring"
      />
    ));

    const ring = screen.getByTestId("ring");
    expect(ring).toHaveAttribute("aria-valuenow", "100");
    const first = arc(ring, 0);
    const second = arc(ring, 1);
    const circumference = 2 * Math.PI * Number(first.getAttribute("r"));
    expect(Number(first.getAttribute("stroke-dasharray").split(" ")[0])).toBeCloseTo(circumference * 0.6, 2);
    expect(Number(second.getAttribute("stroke-dashoffset"))).toBeCloseTo(circumference * 0.6, 2);
    expect(first.getAttribute("stroke")).not.toBe(second.getAttribute("stroke"));
  });

  test("size, thickness, round caps and the centred label are rendered", () => {
    render(() => (
      <RingProgress value={70} size={120} thickness={10} roundCaps label="70%" data-testid="ring" />
    ));

    const ring = screen.getByTestId("ring");
    expect(ring.style.width).toBe("120px");
    expect(ring.style.height).toBe("120px");
    const svg = ring.querySelector("svg")!;
    expect(svg.getAttribute("width")).toBe("120");
    expect(svg.getAttribute("viewBox")).toBe("0 0 120 120");
    expect(arc(ring).getAttribute("stroke-width")).toBe("10");
    expect(arc(ring).getAttribute("stroke-linecap")).toBe("round");
    expect(ring).toHaveTextContent("70%");
    const label = ring.querySelector(".pointer-events-none") as HTMLElement;
    expect(label.style.fontSize).toBe(`${typeSize("display")}px`);
  });

  test("the centre label snaps to the shared ladder and never drops below 12px", () => {
    const scale = Object.values(TYPE_SCALE).map((s) => s.size);
    for (const size of [8, 40, 48, 80, 100, 120, 160] as const) {
      render(() => <RingProgress value={50} size={size} label="50%" data-testid={`ring-${size}`} />);
      const label = screen.getByTestId(`ring-${size}`).querySelector(".pointer-events-none") as HTMLElement;
      const px = Number.parseFloat(label.style.fontSize);
      expect(scale, `size ${size}`).toContain(px);
      expect(px, `size ${size}`).toBeGreaterThanOrEqual(typeSize("micro"));
    }
  });
});

describe("RingProgress — rail, values and clamping", () => {
  test("the rail is the shared hairline token, not muted text", () => {
    render(() => <RingProgress value={50} data-testid="ring-track" />);
    const track = screen.getByTestId("ring-track").querySelector("svg circle") as SVGCircleElement;
    expect(track.getAttribute("stroke")).toBe(palette.BORDER);
    expect(track.getAttribute("stroke")).not.toBe(palette.TEXT_MUTED);
  });

  test("negative sections cannot reverse the ring or the reported total", () => {
    render(() => (
      <RingProgress
        sections={[{ value: 60, color: "success" }, { value: -30, color: "error" }]}
        data-testid="ring-neg"
      />
    ));
    const ring = screen.getByTestId("ring-neg");
    expect(ring).toHaveAttribute("aria-valuenow", "60");
    const second = arc(ring, 1);
    expect(Number(second.getAttribute("stroke-dashoffset"))).toBeGreaterThanOrEqual(0);
    expect(Number(second.getAttribute("stroke-dasharray").split(" ")[0])).toBeGreaterThanOrEqual(1);
  });

  test("mirrors a string label into aria-valuetext", () => {
    render(() => <RingProgress value={50} label="Download progress" data-testid="ring-vt" />);
    expect(screen.getByTestId("ring-vt")).toHaveAttribute("aria-valuetext", "Download progress");
  });
});
