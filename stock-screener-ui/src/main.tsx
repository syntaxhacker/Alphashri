import "./tailwind.css";
import "@/ui/tailwindSafelist";
import "./style.css";
// Without this the `.sn-toast-wrapper` rules never load: the wrapper stays
// `position: static` and the SVG icon stretches to the full page width.
import "solid-notifications/index.css";
import { render } from "solid-js/web";
import App from "./App";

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