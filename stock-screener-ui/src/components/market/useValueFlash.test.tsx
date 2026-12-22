// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, render } from "@solidjs/testing-library";
import { For, createSignal } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  MAX_CONCURRENT_VALUE_FLASHES,
  VALUE_FLASH_DURATION_MS,
  VALUE_FLASH_MOTION_MS,
  flashTint,
  resetValueFlash,
  useValueFlash,
} from "./useValueFlash";
import { NEGATIVE, POSITIVE, SURFACE, TEXT } from "@/ui/palette";
import { contrastRatio } from "@/utils/contrast";

interface MockHandle {
  cancel: ReturnType<typeof vi.fn>;
  cancelled: boolean;
}

interface MockCall {
  targets: HTMLElement[];
  params: Record<string, any>;
  handle: MockHandle;
}

const animeMocks = vi.hoisted(() => {
  const calls: MockCall[] = [];
  const animate = vi.fn((targets: HTMLElement[], params: Record<string, any>) => {
    const handle: MockHandle = {
      cancelled: false,
      cancel: vi.fn(() => {
        handle.cancelled = true;
      }),
    };
    // Mimic the writes Anime.js would perform, so the test can prove the run
    // clears them when it completes or is superseded.
    for (const target of targets) {
      target.style.transform = "translateY(2px)";
      target.style.opacity = "0.7";
      target.style.color = "rgb(47, 163, 107)";
    }
    calls.push({ targets, params, handle });
    return handle;
  });
  const stagger = vi.fn((value: number) => value);
  return { animate, stagger, calls };
});

vi.mock("animejs", () => ({ animate: animeMocks.animate, stagger: animeMocks.stagger }));

function FlashCell(props: {
  symbol: string;
  columnId: string;
  value: number;
  text?: string;
  ink?: () => string;
}): HTMLElement {
  const flash = useValueFlash({
    cellKey: `${props.symbol}|${props.columnId}`,
    columnId: props.columnId,
    value: () => props.value,
    ...(props.ink ? { ink: props.ink } : {}),
  });
  return (
    <span ref={flash.ref} data-flash-direction={flash.direction()}>
      {props.text ?? String(props.value)}
    </span>
  ) as HTMLElement;
}

const flush = () => Promise.resolve();

let originalMatchMedia: typeof window.matchMedia | undefined;

beforeEach(() => {
  originalMatchMedia = window.matchMedia;
});

afterEach(() => {
  cleanup();
  resetValueFlash();
  animeMocks.calls.length = 0;
  animeMocks.animate.mockClear();
  animeMocks.stagger.mockClear();
  if (originalMatchMedia) window.matchMedia = originalMatchMedia;
  else delete (window as { matchMedia?: unknown }).matchMedia;
});

describe("useValueFlash", () => {
  test("a changed value animates exactly once and lands on the exact final text", async () => {
    const [value, setValue] = createSignal(100);
    render(() => <FlashCell symbol="AAA" columnId="close" value={value()} />);

    setValue(101);
    await flush();

    expect(animeMocks.animate).toHaveBeenCalledTimes(1);
    const call = animeMocks.calls[0];
    expect(call.targets).toHaveLength(1);
    expect(call.targets[0]).toHaveTextContent("101");
    expect(call.params.duration).toBe(VALUE_FLASH_DURATION_MS);
    expect(call.params.ease).toBe("out(3)");
    // The tint is held before it fades: motion stays brisk, colour is readable.
    expect(call.params.translateY.duration).toBe(VALUE_FLASH_MOTION_MS);
    const colorTween = call.params.color(undefined, 0) as Record<string, unknown>;
    expect(Array.isArray(colorTween)).toBe(false);
    expect(colorTween.ease).toBe("in(2)");
    expect(typeof colorTween.from).toBe("string");
    expect(typeof colorTween.to).toBe("string");
    expect(call.targets[0]).toHaveAttribute("data-flash-direction", "up");

    call.params.onComplete?.();
    expect(call.targets[0].style.transform).toBe("");
    expect(call.targets[0].style.opacity).toBe("");
    expect(call.targets[0].style.color).toBe("");
    expect(call.targets[0]).toHaveTextContent("101");
  });

  test("an unchanged value does not animate", async () => {
    const [value] = createSignal(100);
    const [tick, setTick] = createSignal(0);
    render(() => (
      <div data-tick={tick()}>
        <FlashCell symbol="AAA" columnId="close" value={value()} />
      </div>
    ));

    setTick(1);
    await flush();
    expect(animeMocks.animate).not.toHaveBeenCalled();
  });

  test("an unrelated re-render does not animate", async () => {
    const [value] = createSignal(100);
    const [tick, setTick] = createSignal(0);
    render(() => (
      <div data-tick={tick()}>
        <FlashCell symbol="AAA" columnId="close" value={value()} />
      </div>
    ));

    setTick(2);
    setTick(3);
    await flush();
    expect(animeMocks.animate).not.toHaveBeenCalled();
  });

  test("reduced motion sets the final state instantly", () => {
    window.matchMedia = vi.fn(() => ({
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })) as unknown as typeof window.matchMedia;

    const [value, setValue] = createSignal(100);
    render(() => <FlashCell symbol="AAA" columnId="close" value={value()} />);

    setValue(105);

    expect(animeMocks.animate).not.toHaveBeenCalled();
    const cell = document.querySelector('[data-flash-direction="flat"]');
    expect(cell).toHaveTextContent("105");
    expect((cell as HTMLElement).style.transform).toBe("");
  });

  test("a superseded update cancels the previous run", async () => {
    const [value, setValue] = createSignal(100);
    render(() => <FlashCell symbol="AAA" columnId="close" value={value()} />);

    setValue(101);
    await flush();
    const first = animeMocks.calls[0];
    expect(first.handle.cancel).not.toHaveBeenCalled();

    setValue(102);
    await flush();

    expect(first.handle.cancel).toHaveBeenCalledTimes(1);
    expect(animeMocks.animate).toHaveBeenCalledTimes(2);
    expect(animeMocks.calls[1].targets[0]).toHaveTextContent("102");
  });

  test("unmount cancels an in-flight run", async () => {
    const [value, setValue] = createSignal(100);
    const view = render(() => <FlashCell symbol="AAA" columnId="close" value={value()} />);

    setValue(101);
    await flush();
    const call = animeMocks.calls[0];

    view.unmount();
    await flush();
    expect(call.handle.cancel).toHaveBeenCalledTimes(1);
  });

  test("one tick across 30 rows coalesces to one animate() per column group", async () => {
    const [round, setRound] = createSignal(0);
    const columns = ["close", "day_change", "relative_volume"] as const;
    const rows = Array.from({ length: 30 }, (_, index) => index);

    render(() => (
      <div>
        <For each={rows}>
          {(row) => (
            <For each={columns}>
              {(column) => (
                <FlashCell
                  symbol={`S${row}`}
                  columnId={column}
                  value={row + round() * 10}
                />
              )}
            </For>
          )}
        </For>
      </div>
    ));

    setRound(1);
    await flush();

    expect(animeMocks.animate).toHaveBeenCalledTimes(columns.length);
    expect(animeMocks.calls.map((call) => call.targets.length)).toEqual([30, 30, 30]);
    expect(animeMocks.stagger).toHaveBeenCalledTimes(columns.length);
  });

  test("caps concurrent column animations", async () => {
    const [round, setRound] = createSignal(0);
    const columns = Array.from({ length: MAX_CONCURRENT_VALUE_FLASHES + 3 }, (_, i) => `c${i}`);

    render(() => (
      <div>
        <For each={columns}>
          {(column) => <FlashCell symbol="CAP" columnId={column} value={round()} />}
        </For>
      </div>
    ));

    setRound(1);
    await flush();
    expect(animeMocks.animate).toHaveBeenCalledTimes(MAX_CONCURRENT_VALUE_FLASHES);
  });

  test("a direction-coloured cell starts its tween from a contrasting wash", async () => {
    const [value, setValue] = createSignal(100);
    render(() => (
      <FlashCell symbol="AAA" columnId="day_change" value={value()} ink={() => POSITIVE} />
    ));

    setValue(101);
    await flush();

    const colorTween = animeMocks.calls[0].params.color(undefined, 0) as Record<string, unknown>;
    expect(colorTween.to).toBe(POSITIVE);
    expect(colorTween.from).not.toBe(POSITIVE);
    expect(contrastRatio(String(colorTween.from), POSITIVE)).toBeGreaterThan(2);
  });
});

describe("flashTint", () => {
  test("keeps the direction tint when the cell's ink is neutral", () => {
    expect(flashTint("up", TEXT, SURFACE)).toBe(POSITIVE);
    expect(flashTint("down", TEXT, SURFACE)).toBe(NEGATIVE);
  });

  test("never animates a direction colour to itself", () => {
    for (const [direction, ink] of [
      ["up", POSITIVE],
      ["down", NEGATIVE],
    ] as const) {
      const tint = flashTint(direction, ink, SURFACE);
      expect(tint).not.toBe(ink);
      // Visible against both the ink it leaves and the surface behind it.
      expect(contrastRatio(tint, ink)).toBeGreaterThan(2);
      expect(contrastRatio(tint, SURFACE)).toBeGreaterThan(2);
    }
  });

  test("picks a dark wash on a light surface instead of a light-on-light one", () => {
    const tint = flashTint("up", POSITIVE, "#F0F6FC");
    expect(contrastRatio(tint, "#F0F6FC")).toBeGreaterThan(4);
  });
});
