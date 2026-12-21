import { createEffect, createMemo, createSignal, onCleanup } from "solid-js";

/**
 * One subscription counter for a store channel, re-armed whenever the
 * subscribe function identity changes (a different store is an owner change).
 * The accessor must be read by the consumer to observe notifications.
 */
function useSubscriptionVersion(subscribe: (callback: () => void) => () => void): () => number {
  const [version, setVersion] = createSignal(0);

  createEffect(() => {
    const unsubscribe = subscribe(() => setVersion((n) => n + 1));
    onCleanup(() => unsubscribe());
  });

  return version;
}

/**
 * Subscribe to a store for the lifetime of the owner and expose the
 * invalidation counter as an accessor.
 *
 * Solid has no re-render: writing a signal nobody reads does nothing, so the
 * consumer must read `version()` (in JSX, a memo, or an effect) to pick the
 * store's notifications up. Returning the accessor is what makes the
 * subscription observable — and it is a no-op for the callers that ignore it.
 */
export function useStoreSubscription(subscribe: (callback: () => void) => () => void): () => number {
  return useSubscriptionVersion(subscribe);
}

/**
 * Field-scoped store subscription: the one shape every hook uses instead of
 * hand-rolling `useStoreSubscription((cb) => store.subscribeToFields([...], cb))`.
 * `fields` is a fixed list, so passing a fresh array literal per call is fine.
 */
export function useStoreFields<K>(
  subscribeToFields: (fields: readonly K[], callback: () => void) => () => void,
  fields: readonly K[],
): () => number {
  return useSubscriptionVersion((callback) => subscribeToFields(fields, callback));
}

/**
 * Reads a store snapshot reactively: returns a memo that re-runs whenever the
 * store notifies (via `subscribe`). Use as `const state = useStoreSnapshot(subscribe, getState)`
 * and read `state()` in JSX / memos so the store's live updates reach the DOM.
 */
export function useStoreSnapshot<T>(
  subscribe: (callback: () => void) => () => void,
  getState: () => T,
  equals?: (prev: T, next: T) => boolean,
): () => T {
  const version = useSubscriptionVersion(subscribe);

  return createMemo(
    () => {
      // The memo must read the getter: Solid tracks dependencies on reads, so
      // reading the setter never invalidates this memo when the store notifies.
      version();
      return getState();
    },
    undefined,
    equals ? { equals } : undefined,
  );
}
