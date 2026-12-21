// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { useStoreFields, useStoreSnapshot, useStoreSubscription } from "./useStoreSubscription";
import { renderSolidHook } from "../test-utils/solidRenderHook";

afterEach(() => {
  vi.clearAllMocks();
});

describe("useStoreSubscription", () => {
  it("subscribes on mount and unsubscribes on unmount", () => {
    const unsubscribe = vi.fn();
    const subscribe = vi.fn().mockReturnValue(unsubscribe);

    const { unmount } = renderSolidHook(() => useStoreSubscription(subscribe));

    expect(subscribe).toHaveBeenCalledTimes(1);
    expect(typeof subscribe.mock.calls[0][0]).toBe("function");

    unmount();

    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("triggers re-render when subscription callback fires", () => {
    const unsubscribe = vi.fn();
    let callback: (() => void) | null = null;
    const subscribe = vi.fn().mockImplementation((cb: () => void) => {
      callback = cb;
      return unsubscribe;
    });

    // The hook returns the invalidation counter; reading it is what a Solid
    // component/memo does to pick up the store's notifications.
    const { result } = renderSolidHook(() => useStoreSubscription(subscribe));

    expect(callback).not.toBeNull();

    const initialCount = result.current();

    callback!();

    expect(result.current()).toBeGreaterThan(initialCount);
  });

  it("handles subscribe function changes", () => {
    const unsub1 = vi.fn();
    const unsub2 = vi.fn();
    const sub1 = vi.fn().mockReturnValue(unsub1);
    const sub2 = vi.fn().mockReturnValue(unsub2);

    // A different subscribe function is an owner change: the old subscription
    // is cleaned up and the new one is established.
    const { rerender, unmount } = renderSolidHook(
      (props: { sub: (cb: () => void) => () => void }) => useStoreSubscription(props.sub),
      { initialProps: { sub: sub1 } },
    );

    expect(sub1).toHaveBeenCalledTimes(1);

    rerender({ sub: sub2 });

    expect(unsub1).toHaveBeenCalledTimes(1);
    expect(sub2).toHaveBeenCalledTimes(1);

    unmount();

    expect(unsub2).toHaveBeenCalledTimes(1);
  });
});

describe("useStoreFields", () => {
  it("forwards its field list to subscribeToFields and unsubscribes on unmount", () => {
    const unsubscribe = vi.fn();
    const subscribeToFields = vi.fn().mockReturnValue(unsubscribe);

    const { unmount } = renderSolidHook(() =>
      useStoreFields(subscribeToFields, ["positions", "portfolio"]),
    );

    expect(subscribeToFields).toHaveBeenCalledTimes(1);
    expect(subscribeToFields.mock.calls[0][0]).toEqual(["positions", "portfolio"]);
    expect(typeof subscribeToFields.mock.calls[0][1]).toBe("function");

    unmount();

    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });
});

describe("useStoreSnapshot", () => {
  it("re-runs the memo with a fresh store value whenever the store notifies", () => {
    let state = 0;
    let notify: (() => void) | null = null;
    const unsubscribe = vi.fn();
    const subscribe = vi.fn().mockImplementation((cb: () => void) => {
      notify = cb;
      return unsubscribe;
    });
    const getState = vi.fn(() => state);

    const { result } = renderSolidHook(() => useStoreSnapshot(subscribe, getState));

    expect(notify).not.toBeNull();
    expect(result.current()).toBe(0);
    expect(getState).toHaveBeenCalledTimes(1);

    state = 1;
    notify!();

    expect(getState).toHaveBeenCalledTimes(2);
    expect(result.current()).toBe(1);

    state = 2;
    notify!();

    expect(getState).toHaveBeenCalledTimes(3);
    expect(result.current()).toBe(2);
  });

  it("honours an equality comparator so equivalent snapshots keep the previous reference", () => {
    let notify: (() => void) | null = null;
    const subscribe = vi.fn((cb: () => void) => {
      notify = cb;
      return vi.fn();
    });
    const first = { items: ["a"], loading: false };
    const getState = vi.fn(() => ({ items: ["a"], loading: false }));

    const { result } = renderSolidHook(() =>
      useStoreSnapshot(subscribe, getState, (prev, next) =>
        prev.items.length === next.items.length &&
        prev.items.every((item, index) => item === next.items[index]) &&
        prev.loading === next.loading,
      ),
    );

    const initial = result.current();
    expect(initial).toEqual(first);
    notify!();
    expect(getState).toHaveBeenCalledTimes(2);
    // Equal by comparator: the memo retains the previous snapshot reference.
    expect(result.current()).toBe(initial);
  });
});
