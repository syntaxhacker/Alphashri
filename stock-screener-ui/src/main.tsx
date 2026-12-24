import "./tailwind.css";
import "@/ui/tailwindSafelist";
import "./style.css";
// Without this the `.sn-toast-wrapper` rules never load: the wrapper stays
// `position: static` and the SVG icon stretches to the full page width.
import "solid-notifications/index.css";
import { render } from "solid-js/web";
import App from "./App";

const BENIGN_RESIZE_OBSERVER_MESSAGE =
  "ResizeObserver loop completed with undelivered notifications.";

export function isBenignResizeObserverError(event: {
  message?: unknown;
  error?: unknown;
}): boolean {
  const errorMessage =
    event.error && typeof event.error === "object" && "message" in event.error
      ? (event.error as { message?: unknown }).message
      : undefined;
  return (
    event.message === BENIGN_RESIZE_OBSERVER_MESSAGE ||
    errorMessage === BENIGN_RESIZE_OBSERVER_MESSAGE
  );
}

window.addEventListener("error", (event: ErrorEvent) => {
  if (!isBenignResizeObserverError(event)) return;
  // Vite's dev client binds its `error` listener before this entry module and
  // forwards every uncaught event to the server log, ignoring defaultPrevented.
  event.preventDefault();
  event.stopImmediatePropagation();
});

if (import.meta.env.VITE_SENTRY_DSN) {
  // Session Replay records every DOM mutation. On the Index Report (1 Hz spot
  // tick, thousands of table cells, chart overlays) it can pin hundreds of MB
  // for the life of the tab. Keep it opt-in for a deliberate debugging run.
  const replayEnabled = import.meta.env.VITE_SENTRY_REPLAY === "1";
  // Load Sentry only when a DSN is configured: a static import ships the SDK
  // in the entry chunk even in builds that never initialize it.
  const Sentry = await import("@sentry/solid");
  Sentry.init({
    dsn: import.meta.env.VITE_SENTRY_DSN,
    environment: import.meta.env.MODE,
    integrations: [
      Sentry.browserTracingIntegration(),
      ...(replayEnabled
        ? [Sentry.replayIntegration({ maskAllText: true, blockAllMedia: true })]
        : []),
    ],
    tracesSampleRate: 0.1,
    ...(replayEnabled
      ? { replaysSessionSampleRate: 0.05, replaysOnErrorSampleRate: 0.25 }
      : {}),
  });
}

const root = document.getElementById("app");
if (!root) {
  throw new Error("Missing #app root element");
}

// The router is mounted inside `App` because `AppLayout` reads `useLocation()`.
// The toast host lives in `Shell` so its controls can reach SymbolDockProvider.
render(() => <App />, root);