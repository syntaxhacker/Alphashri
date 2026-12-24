// @vitest-environment happy-dom
import { describe, expect, test } from "vitest";
import { BarSpringBank, Spring } from "./themeBarSprings";

/** Deterministic frame scheduler: nothing runs until the test calls run(). */
function fakeFrames() {
  let next = 0;
  const queue = new Map<number, FrameRequestCallback>();
  return {
    request: (callback: FrameRequestCallback): number => {
      next += 1;
      queue.set(next, callback);
      return next;
    },
    cancel: (handle: number): void => {
      queue.delete(handle);
    },
    run(now: number): void {
      const pending = [...queue.values()];
      queue.clear();
      for (const callback of pending) callback(now);
    },
    get pending(): number {
      return queue.size;
    },
  };
}

const scaleOf = (element: HTMLElement): number => {
  const match = /scaleX\(([-\d.]+)\)/.exec(element.style.transform);
  return match ? Number.parseFloat(match[1]!) : Number.NaN;
};

describe("Spring", () => {
  test("integrates toward the target, keeps momentum on retarget and settles exactly", () => {
    const spring = new Spring(0);
    spring.set(1);
    for (let i = 0; i < 600 && !spring.settled; i += 1) spring.step(1 / 60);
    expect(spring.settled).toBe(true);
    expect(spring.value).toBe(1);

    spring.set(0);
    spring.step(1 / 60);
    // A retarget starts from the current position, not from zero.
    expect(spring.value).toBeGreaterThan(0);
    expect(spring.velocity).toBeLessThan(0);
  });

  test("snaps instead of integrating under reduced motion", () => {
    const spring = new Spring(0);
    spring.set(0.7);
    spring.step(0.016, true);
    expect(spring.value).toBe(0.7);
    expect(spring.velocity).toBe(0);
    expect(spring.settled).toBe(true);
  });
});

describe("BarSpringBank", () => {
  test("integrates to the target and stops requesting frames after it settles", () => {
    const frames = fakeFrames();
    const bank = new BarSpringBank({ requestFrame: frames.request, cancelFrame: frames.cancel });
    const element = document.createElement("div");
    bank.register("row:positive", element, 0);
    expect(element.style.transform).toBe("scaleX(0)");

    bank.setTarget("row:positive", 1);
    expect(bank.running).toBe(true);
    let now = 0;
    for (let i = 0; i < 600 && frames.pending > 0; i += 1) {
      now += 16;
      frames.run(now);
    }
    expect(bank.running).toBe(false);
    expect(frames.pending).toBe(0);
    expect(scaleOf(element)).toBe(1);
    bank.dispose();
  });

  test("clamps a long frame gap so a background tab cannot inject a huge step", () => {
    const frames = fakeFrames();
    const bank = new BarSpringBank({ requestFrame: frames.request, cancelFrame: frames.cancel });
    const element = document.createElement("div");
    bank.register("row:negative", element, 0);
    bank.setTarget("row:negative", 1);

    frames.run(1_000);
    frames.run(11_000); // 10 s gap integrates as one 33 ms frame
    const scale = scaleOf(element);
    expect(scale).toBeGreaterThan(0);
    expect(scale).toBeLessThan(1);
    bank.dispose();
  });

  test("reduced motion snaps every bar and never schedules a frame", () => {
    const frames = fakeFrames();
    const bank = new BarSpringBank({ requestFrame: frames.request, cancelFrame: frames.cancel });
    const element = document.createElement("div");
    bank.register("row:positive", element, 0);
    bank.setReduced(true);
    bank.setTarget("row:positive", 0.4);

    expect(scaleOf(element)).toBe(0.4);
    expect(bank.running).toBe(false);
    expect(frames.pending).toBe(0);
    bank.dispose();
  });

  test("does not run while the document is hidden and resumes when visible", () => {
    const frames = fakeFrames();
    const bank = new BarSpringBank({ requestFrame: frames.request, cancelFrame: frames.cancel });
    const element = document.createElement("div");
    bank.register("row:positive", element, 0);

    const original = Object.getOwnPropertyDescriptor(document, "hidden");
    let hidden = true;
    Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
    try {
      bank.setTarget("row:positive", 1);
      expect(bank.running).toBe(false);
      expect(frames.pending).toBe(0);
      expect(scaleOf(element)).toBe(0);

      hidden = false;
      document.dispatchEvent(new Event("visibilitychange"));
      expect(bank.running).toBe(true);
    } finally {
      if (original) Object.defineProperty(document, "hidden", original);
      else Reflect.deleteProperty(document, "hidden");
      bank.dispose();
    }
  });

  test("pauses while the board is out of view and restarts when it intersects", () => {
    const frames = fakeFrames();
    let notify: IntersectionObserverCallback = () => {};
    class ObserverStub {
      constructor(callback: IntersectionObserverCallback) {
        notify = callback;
      }
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
      takeRecords(): IntersectionObserverEntry[] {
        return [];
      }
      root = null;
      rootMargin = "";
      thresholds = [];
    }
    const original = globalThis.IntersectionObserver;
    globalThis.IntersectionObserver = ObserverStub as unknown as typeof IntersectionObserver;
    try {
      const bank = new BarSpringBank({ requestFrame: frames.request, cancelFrame: frames.cancel });
      bank.attach(document.createElement("div"));
      notify([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver);

      const element = document.createElement("div");
      bank.register("row:positive", element, 0);
      bank.setTarget("row:positive", 1);
      expect(bank.running).toBe(false);

      notify([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
      expect(bank.running).toBe(true);
      bank.dispose();
    } finally {
      if (original) globalThis.IntersectionObserver = original;
      else Reflect.deleteProperty(globalThis, "IntersectionObserver");
    }
  });

  test("writes a transform only when the rounded scale changes", () => {
    const frames = fakeFrames();
    const bank = new BarSpringBank({ requestFrame: frames.request, cancelFrame: frames.cancel });
    const writes: string[] = [];
    const style = new Proxy({} as CSSStyleDeclaration, {
      set(_target, property, value: string) {
        if (property === "transform") writes.push(value);
        return true;
      },
    });
    const element = { style } as unknown as HTMLElement;
    bank.register("row:positive", element, 0);
    expect(writes).toEqual(["scaleX(0)"]);

    // Rounds to the same three decimals, so nothing reaches the DOM.
    bank.setTarget("row:positive", 0.0004);
    let now = 0;
    while (frames.pending > 0) {
      now += 16;
      frames.run(now);
    }
    expect(writes).toEqual(["scaleX(0)"]);
    bank.dispose();
  });

  test("unregister drops the element and its target", () => {
    const frames = fakeFrames();
    const bank = new BarSpringBank({ requestFrame: frames.request, cancelFrame: frames.cancel });
    const element = document.createElement("div");
    bank.register("row:positive", element, 0);
    bank.unregister("row:positive", element);
    bank.setTarget("row:positive", 1);
    expect(bank.running).toBe(false);
    bank.dispose();
  });
});
