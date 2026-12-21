/** A throwing listener must not stop the rest of the fan-out. */
function deliverSafely(callback: () => void): void {
  try {
    callback();
  } catch (error) {
    console.error("Subscriber callback failed:", error);
  }
}

export function createSubscriber() {
  const subscribers: Set<() => void> = new Set();
  let batchDepth = 0;
  let pending = false;

  function deliver() {
    // Copy first: a listener that subscribes during delivery must not be
    // visited in the same pass (Set.forEach would).
    for (const callback of Array.from(subscribers)) deliverSafely(callback);
  }

  function notify() {
    if (batchDepth > 0) {
      pending = true;
      return;
    }
    deliver();
  }

  /**
   * Coalesce every `notify` made synchronously inside `fn` into one fan-out
   * when the outermost batch ends. A setter that writes several fields (or a
   * loader that runs several setters) no longer wakes consumers once per
   * write. Nested batches flush only at depth 0.
   */
  function batch<T>(fn: () => T): T {
    batchDepth++;
    try {
      return fn();
    } finally {
      batchDepth--;
      if (batchDepth === 0 && pending) {
        pending = false;
        deliver();
      }
    }
  }

  function subscribe(callback: () => void): () => void {
    subscribers.add(callback);
    return () => subscribers.delete(callback);
  }

  return { subscribe, notify, batch };
}

/**
 * Like {@link createSubscriber}, but callers can also register for a subset of
 * fields and pass the changed fields to `notify`.
 *
 * `subscribe` keeps its old meaning — a global listener fires on **every**
 * notify, unchanged — so existing consumers see identical behaviour. Field
 * listeners only fire when one of their registered fields is in the notify's
 * field list, which lets narrow memos avoid recomputing on unrelated writes.
 *
 * A listener registered for several fields fires at most once per notify even
 * if more than one of those fields changed in the same batch.
 *
 * `batch(fn)` coalesces all synchronous notifies inside `fn`: global listeners
 * are woken once and field listeners once for the union of the changed fields.
 */
export function createFieldSubscriber<K extends string>() {
  const globalListeners = new Set<() => void>();
  const byField = new Map<K, Set<() => void>>();
  let batchDepth = 0;
  let pending = false;
  let pendingFields = new Set<K>();

  function deliver(fields?: readonly K[]): void {
    // Snapshot each set: registrations made during delivery belong to the next
    // notify, and one throwing listener must not skip the others.
    for (const listener of Array.from(globalListeners)) deliverSafely(listener);
    if (!fields || fields.length === 0) return;

    const due = new Set<() => void>();
    for (const field of fields) {
      const listeners = byField.get(field);
      if (!listeners) continue;
      for (const listener of listeners) due.add(listener);
    }
    for (const listener of Array.from(due)) deliverSafely(listener);
  }

  function notify(fields?: readonly K[]): void {
    if (batchDepth > 0) {
      pending = true;
      if (fields && fields.length > 0) {
        for (const field of fields) pendingFields.add(field);
      }
      return;
    }
    deliver(fields);
  }

  /**
   * Coalesce synchronous notifies into one fan-out at the end of the
   * outermost batch. Field listeners see the union of changed fields once;
   * global listeners are woken once, exactly as if a single notify ran.
   */
  function batch<T>(fn: () => T): T {
    batchDepth++;
    try {
      return fn();
    } finally {
      batchDepth--;
      if (batchDepth === 0 && pending) {
        const fields = Array.from(pendingFields);
        pending = false;
        pendingFields = new Set<K>();
        deliver(fields);
      }
    }
  }

  function subscribe(callback: () => void): () => void {
    globalListeners.add(callback);
    return () => {
      globalListeners.delete(callback);
    };
  }

  function subscribeToFields(fields: readonly K[], callback: () => void): () => void {
    for (const field of fields) {
      let listeners = byField.get(field);
      if (!listeners) {
        listeners = new Set();
        byField.set(field, listeners);
      }
      listeners.add(callback);
    }
    return () => {
      for (const field of fields) byField.get(field)?.delete(callback);
    };
  }

  return { subscribe, subscribeToFields, notify, batch };
}
