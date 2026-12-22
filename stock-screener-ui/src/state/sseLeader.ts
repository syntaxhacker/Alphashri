// Cross-tab leader election for long-lived SSE streams. Chrome allows ~6
// HTTP/1.1 connections per origin, so only one visible tab may own streams.

export interface SseLeaderState {
  isLeader: boolean;
  visible: boolean;
}

const LOCK_NAME = "alphashri-sse-leader";
const LEASE_KEY = "alphashri-sse-leader-lease";
const LEASE_TTL_MS = 6000;
const TICK_MS = 2000;

type Listener = (state: SseLeaderState) => void;

interface Lease {
  id: string;
  expiresAt: number;
}

const TAB_ID = (() => {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tab-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
})();

function hasDom(): boolean {
  return typeof window !== "undefined" && typeof document !== "undefined";
}

function isVisibleNow(): boolean {
  if (!hasDom()) return true;
  return document.visibilityState !== "hidden";
}

function createInitialState(): SseLeaderState {
  if (!hasDom()) return { isLeader: true, visible: true };
  return { isLeader: false, visible: isVisibleNow() };
}

let state: SseLeaderState = createInitialState();
const subscribers = new Set<Listener>();

let running = false;
let refCount = 0;
let intervalId: ReturnType<typeof setInterval> | null = null;
let lockManager: LockManager | null = null;
let useLocks = false;

let lockRequestSeq = 0;
let lockHeld = false;
let lockBusy = false;
let releaseHeldLock: (() => void) | null = null;
/** Last localStorage lease write (fallback election); throttled see `writeLease`. */
let lastLeaseWriteAt = Number.NEGATIVE_INFINITY;

function setState(partial: Partial<SseLeaderState>): void {
  const next = { ...state, ...partial };
  if (next.isLeader === state.isLeader && next.visible === state.visible) return;
  state = next;
  const snapshot = { ...state };
  for (const listener of Array.from(subscribers)) listener(snapshot);
}

export function getSseLeaderState(): SseLeaderState {
  return { ...state };
}

export function subscribeSseLeader(listener: Listener): () => void {
  subscribers.add(listener);
  return () => {
    subscribers.delete(listener);
  };
}

function getLockManager(): LockManager | null {
  if (typeof navigator === "undefined") return null;
  const locks = (navigator as Navigator & { locks?: LockManager }).locks;
  if (!locks || typeof locks.request !== "function") return null;
  return locks;
}

function readLease(): Lease | null {
  if (!hasDom()) return null;
  try {
    const raw = window.localStorage.getItem(LEASE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { id?: unknown; expiresAt?: unknown };
    if (typeof parsed?.id !== "string" || typeof parsed?.expiresAt !== "number") return null;
    return { id: parsed.id, expiresAt: parsed.expiresAt };
  } catch {
    return null;
  }
}

function writeLease(force = false): void {
  if (!hasDom()) return;
  const now = Date.now();
  // Refresh a still-valid lease at most twice per TTL. With the 2 s election
  // tick that means one write every 4 s against a 6 s TTL, so the lease is
  // always at least 2 s from expiry when the next write lands. A missing or
  // expired lease is written immediately (`force`): that is a claim, not a
  // refresh, and delaying it would leave a window with no lease at all.
  if (!force && now - lastLeaseWriteAt < LEASE_TTL_MS / 2) return;
  const lease: Lease = { id: TAB_ID, expiresAt: now + LEASE_TTL_MS };
  try {
    window.localStorage.setItem(LEASE_KEY, JSON.stringify(lease));
    // Only a successful write counts as a refresh. A throwing setItem
    // (quota/security) wrote no lease, so suppressing the next attempt for
    // TTL/2 would just delay retrying a write that never landed - retry
    // suppression on failure is deliberately NOT intended.
    lastLeaseWriteAt = now;
  } catch {
    // Storage can be unavailable (private mode/quota); the tab still leads
    // on its own and other tabs cannot coordinate via storage.
  }
}

function clearOwnLease(): void {
  if (!hasDom()) return;
  try {
    const current = readLease();
    if (!current || current.id === TAB_ID) {
      window.localStorage.removeItem(LEASE_KEY);
    }
  } catch {
    // ignore unavailable storage
  }
}

function evaluateLease(): void {
  if (!running || !hasDom() || !isVisibleNow()) return;
  const now = Date.now();
  const lease = readLease();
  if (lease && lease.id !== TAB_ID && lease.expiresAt > now) {
    setState({ isLeader: false, visible: true });
    return;
  }
  // Only a still-valid own lease may wait for the next refresh window; with no
  // lease (or an expired one) the claim must be written now.
  const ownLeaseValid = lease !== null && lease.id === TAB_ID && lease.expiresAt > now;
  writeLease(!ownLeaseValid);
  setState({ isLeader: true, visible: true });
}

function releaseLockInternal(): void {
  // Invalidate any in-flight callback so it cannot start holding the lock.
  lockRequestSeq++;
  const release = releaseHeldLock;
  releaseHeldLock = null;
  lockHeld = false;
  lockBusy = false;
  release?.();
}

function acquireLock(): void {
  if (!running || !hasDom() || !isVisibleNow()) return;
  if (!lockManager || lockHeld || lockBusy) return;

  const locks = lockManager;
  const seq = ++lockRequestSeq;
  let granted = false;
  lockBusy = true;

  let request: Promise<unknown>;
  try {
    request = locks.request(
      LOCK_NAME,
      { ifAvailable: true, mode: "exclusive" },
      (lock) => {
        if (seq !== lockRequestSeq) return undefined;
        if (!lock) {
          lockBusy = false;
          setState({ isLeader: false });
          return undefined;
        }
        if (!running || !isVisibleNow()) {
          lockBusy = false;
          return undefined;
        }
        granted = true;
        lockHeld = true;
        lockBusy = false;
        const held = new Promise<void>((resolve) => {
          releaseHeldLock = resolve;
        });
        setState({ isLeader: true, visible: true });
        // A listener may stop/hide reentrantly during setState.
        if (seq !== lockRequestSeq || !running || !isVisibleNow()) {
          releaseLockInternal();
        }
        return held;
      }
    );
  } catch {
    lockBusy = false;
    return;
  }

  void Promise.resolve(request).then(
    () => {
      if (seq !== lockRequestSeq) return;
      lockBusy = false;
      if (granted) {
        granted = false;
        lockHeld = false;
        releaseHeldLock = null;
        setState({ isLeader: false });
      }
    },
    () => {
      if (seq !== lockRequestSeq) return;
      granted = false;
      lockHeld = false;
      lockBusy = false;
      releaseHeldLock = null;
      setState({ isLeader: false });
    }
  );
}

function handleVisibilityChange(): void {
  if (!running) return;
  const visible = isVisibleNow();
  if (visible) {
    setState({ visible: true });
    if (useLocks) acquireLock();
    else evaluateLease();
    return;
  }
  if (useLocks) releaseLockInternal();
  else clearOwnLease();
  setState({ isLeader: false, visible: false });
}

function handleStorage(event: StorageEvent): void {
  if (!running || useLocks) return;
  if (event.key !== null && event.key !== LEASE_KEY) return;
  if (!isVisibleNow()) return;
  evaluateLease();
}

function handlePageHide(): void {
  if (!running) return;
  if (useLocks) releaseLockInternal();
  else clearOwnLease();
  setState({ isLeader: false, visible: isVisibleNow() });
}

function tick(): void {
  if (!running || !hasDom()) return;
  if (!isVisibleNow()) {
    if (state.isLeader || state.visible) {
      if (useLocks) releaseLockInternal();
      else clearOwnLease();
      setState({ isLeader: false, visible: false });
    }
    return;
  }
  if (!state.visible) setState({ visible: true });
  if (useLocks) acquireLock();
  else evaluateLease();
}

function cleanupElection(): void {
  running = false;
  lastLeaseWriteAt = Number.NEGATIVE_INFINITY;
  if (intervalId !== null) {
    clearInterval(intervalId);
    intervalId = null;
  }
  if (hasDom()) {
    document.removeEventListener("visibilitychange", handleVisibilityChange);
    window.removeEventListener("storage", handleStorage);
    window.removeEventListener("pagehide", handlePageHide);
  }
  if (useLocks) releaseLockInternal();
  else if (hasDom()) clearOwnLease();
  useLocks = false;
  lockManager = null;
}

function startElection(): void {
  if (running) return;
  running = true;
  if (!hasDom()) {
    setState({ isLeader: true, visible: true });
    return;
  }
  lockManager = getLockManager();
  useLocks = lockManager !== null;
  document.addEventListener("visibilitychange", handleVisibilityChange);
  window.addEventListener("pagehide", handlePageHide);
  if (!useLocks) window.addEventListener("storage", handleStorage);
  intervalId = setInterval(tick, TICK_MS);

  if (isVisibleNow()) {
    setState({ visible: true });
    if (useLocks) acquireLock();
    else evaluateLease();
  } else {
    if (useLocks) releaseLockInternal();
    else clearOwnLease();
    setState({ isLeader: false, visible: false });
  }
}

export function startSseLeaderElection(): () => void {
  refCount++;
  if (refCount === 1 || !running) startElection();

  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    refCount = Math.max(0, refCount - 1);
    if (refCount > 0) return;
    cleanupElection();
    if (hasDom()) setState({ isLeader: false, visible: isVisibleNow() });
    else setState({ isLeader: true, visible: true });
  };
}

export function __resetSseLeaderForTests(): void {
  cleanupElection();
  refCount = 0;
  subscribers.clear();
  state = createInitialState();
}
