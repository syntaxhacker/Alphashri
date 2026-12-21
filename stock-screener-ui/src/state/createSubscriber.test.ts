import { describe, it, expect, vi } from "vitest";
import { createFieldSubscriber, createSubscriber } from "./createSubscriber";

describe("createSubscriber", () => {
  it("creates subscriber with subscribe and notify", () => {
    const { subscribe, notify } = createSubscriber();
    expect(typeof subscribe).toBe("function");
    expect(typeof notify).toBe("function");
  });

  it("subscribe returns unsubscribe function", () => {
    const { subscribe } = createSubscriber();
    const unsub = subscribe(() => {});
    expect(typeof unsub).toBe("function");
  });

  it("unsubscribe removes callback", () => {
    const { subscribe, notify } = createSubscriber();
    let callCount = 0;
    const unsub = subscribe(() => {
      callCount++;
    });
    unsub();
    notify();
    expect(callCount).toBe(0);
  });

  it("notify calls all subscribers", () => {
    const { subscribe, notify } = createSubscriber();
    let count1 = 0;
    let count2 = 0;
    subscribe(() => count1++);
    subscribe(() => count2++);
    notify();
    expect(count1).toBe(1);
    expect(count2).toBe(1);
  });

  it("notify calls subscribers multiple times", () => {
    const { subscribe, notify } = createSubscriber();
    let count = 0;
    subscribe(() => count++);
    notify();
    notify();
    expect(count).toBe(2);
  });

  it("handles many subscribers", () => {
    const { subscribe, notify } = createSubscriber();
    const counters = Array.from({ length: 10 }, () => ({ count: 0 }));
    counters.forEach((c) => {
      subscribe(() => c.count++);
    });
    notify();
    counters.forEach((c) => expect(c.count).toBe(1));
  });

  it("subscribe can be called multiple times", () => {
    const { subscribe, notify } = createSubscriber();
    let count = 0;
    const unsub1 = subscribe(() => count++);
    const unsub2 = subscribe(() => count++);
    notify();
    expect(count).toBe(2);
    unsub1();
    notify();
    expect(count).toBe(3);
    unsub2();
    notify();
    expect(count).toBe(3);
  });

  it("unsubscribe is idempotent", () => {
    const { subscribe, notify } = createSubscriber();
    let count = 0;
    const unsub = subscribe(() => count++);
    unsub();
    unsub();
    notify();
    expect(count).toBe(0);
  });

  it("batch coalesces synchronous notifies into one fan-out", () => {
    const { subscribe, notify, batch } = createSubscriber();
    const listener = vi.fn();
    subscribe(listener);

    batch(() => {
      notify();
      notify();
      notify();
    });

    expect(listener).toHaveBeenCalledTimes(1);
    notify();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("nested batches flush once at the outermost end", () => {
    const { subscribe, notify, batch } = createSubscriber();
    const listener = vi.fn();
    subscribe(listener);

    batch(() => {
      notify();
      batch(() => notify());
      expect(listener).not.toHaveBeenCalled();
    });

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("batch flushes pending notifies when the body throws", () => {
    const { subscribe, notify, batch } = createSubscriber();
    const listener = vi.fn();
    subscribe(listener);

    expect(() =>
      batch(() => {
        notify();
        throw new Error("boom");
      }),
    ).toThrow("boom");

    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("a throwing subscriber does not stop the later subscribers", () => {
    const { subscribe, notify } = createSubscriber();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const later = vi.fn();
    subscribe(() => {
      throw new Error("boom");
    });
    subscribe(later);

    expect(() => notify()).not.toThrow();

    expect(later).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("does not visit a subscriber registered during delivery until the next notify", () => {
    const { subscribe, notify } = createSubscriber();
    const late = vi.fn();
    subscribe(() => subscribe(late));

    notify();
    expect(late).not.toHaveBeenCalled();

    notify();
    expect(late).toHaveBeenCalledTimes(1);
  });
});

describe("createFieldSubscriber", () => {
  type Field = "loading" | "chain";
  const setup = () => createFieldSubscriber<Field>();

  it("keeps the global subscribe contract: every notify, with or without fields", () => {
    const { subscribe, notify } = setup();
    const listener = vi.fn();
    subscribe(listener);
    notify(["loading"]);
    notify();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("only notifies a field listener when one of its fields changed", () => {
    const { subscribeToFields, notify } = setup();
    const onLoading = vi.fn();
    const onChain = vi.fn();
    subscribeToFields(["loading"], onLoading);
    subscribeToFields(["chain"], onChain);

    notify(["loading"]);
    expect(onLoading).toHaveBeenCalledTimes(1);
    expect(onChain).not.toHaveBeenCalled();

    notify(["chain"]);
    expect(onLoading).toHaveBeenCalledTimes(1);
    expect(onChain).toHaveBeenCalledTimes(1);
  });

  it("fires a multi-field listener once even if several of its fields changed", () => {
    const { subscribeToFields, notify } = setup();
    const listener = vi.fn();
    subscribeToFields(["loading", "chain"], listener);
    notify(["loading", "chain"]);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("does not fire field listeners for a global-only notify", () => {
    const { subscribeToFields, notify } = setup();
    const listener = vi.fn();
    subscribeToFields(["loading"], listener);
    notify();
    expect(listener).not.toHaveBeenCalled();
  });

  it("field unsubscribe removes the listener for all registered fields", () => {
    const { subscribeToFields, notify } = setup();
    const listener = vi.fn();
    const unsub = subscribeToFields(["loading", "chain"], listener);
    unsub();
    notify(["loading"]);
    notify(["chain"]);
    expect(listener).not.toHaveBeenCalled();
  });

  it("batch coalesces field notifies: one global wake, one call per field listener", () => {
    const { subscribe, subscribeToFields, notify, batch } = setup();
    const global = vi.fn();
    const onLoading = vi.fn();
    const onChain = vi.fn();
    subscribe(global);
    subscribeToFields(["loading"], onLoading);
    subscribeToFields(["chain"], onChain);

    batch(() => {
      notify(["loading"]);
      notify(["chain"]);
      notify(["loading"]);
    });

    expect(global).toHaveBeenCalledTimes(1);
    expect(onLoading).toHaveBeenCalledTimes(1);
    expect(onChain).toHaveBeenCalledTimes(1);
  });

  it("a fieldless notify inside a batch still never wakes field listeners", () => {
    const { subscribe, subscribeToFields, notify, batch } = setup();
    const global = vi.fn();
    const onLoading = vi.fn();
    subscribe(global);
    subscribeToFields(["loading"], onLoading);

    batch(() => {
      notify();
      notify();
    });

    expect(global).toHaveBeenCalledTimes(1);
    expect(onLoading).not.toHaveBeenCalled();
  });

  it("a throwing global listener does not stop field listeners", () => {
    const { subscribe, subscribeToFields, notify } = setup();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const onLoading = vi.fn();
    subscribe(() => {
      throw new Error("boom");
    });
    subscribeToFields(["loading"], onLoading);

    expect(() => notify(["loading"])).not.toThrow();

    expect(onLoading).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("a throwing field listener does not stop another field listener", () => {
    const { subscribeToFields, notify } = setup();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const later = vi.fn();
    subscribeToFields(["loading"], () => {
      throw new Error("boom");
    });
    subscribeToFields(["loading"], later);

    expect(() => notify(["loading"])).not.toThrow();

    expect(later).toHaveBeenCalledTimes(1);
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it("does not visit a global listener registered during delivery until the next notify", () => {
    const { subscribe, notify } = setup();
    const late = vi.fn();
    subscribe(() => subscribe(late));

    notify(["loading"]);
    expect(late).not.toHaveBeenCalled();

    notify(["loading"]);
    expect(late).toHaveBeenCalledTimes(1);
  });
});
