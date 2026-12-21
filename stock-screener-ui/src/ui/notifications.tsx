import { dismissToast, showToast, ToastProvider, Toaster } from "solid-notifications";
import type { Toast, ToastContent } from "solid-notifications";
import type { JSX } from "solid-js";
import { Portal } from "solid-js/web";
import type { UIThemeNotifyProps } from "./types";
import { useColorScheme } from "./hooks";

type ToastType = "default" | "success" | "error" | "warning" | "info";

/** One optional affordance under a toast, e.g. "Open Settings" on an error. */
export type NotifyAction = {
  label: string;
  /** Run before the toast is dismissed. */
  onClick?: () => void;
  /** When present the action renders as a real link instead of a button. */
  href?: string;
};

/**
 * The public notify props plus an optional action. Declared locally so the
 * exported `UIThemeNotifyProps` (and every existing caller) stays unchanged.
 */
export type NotifyOptions = UIThemeNotifyProps & {
  action?: NotifyAction;
};

function mapColorToVariant(color?: string): ToastType {
  if (!color) return "default";
  const c = String(color).toLowerCase();
  if (c === "success") return "success";
  if (c === "error" || c === "danger") return "error";
  if (c === "warning") return "warning";
  if (c === "primary" || c === "info") return "info";
  return "default";
}

const POSITION = { positionX: "right", positionY: "bottom" } as const;

const BODY_STYLE: JSX.CSSProperties = {
  display: "flex",
  "flex-direction": "column",
  gap: "4px",
};

const ACTION_STYLE: JSX.CSSProperties = {
  "align-self": "flex-start",
  margin: "2px 0 0",
  padding: "0",
  border: "none",
  background: "none",
  color: "inherit",
  font: "inherit",
  cursor: "pointer",
  "text-decoration": "underline",
};

function renderAction(toast: Toast, action: NotifyAction): JSX.Element {
  const run = () => {
    action.onClick?.();
    dismissToast({ id: toast.toastConfig.id });
  };
  if (action.href) {
    return (
      <a data-part="toast-action" href={action.href} style={ACTION_STYLE} onClick={run}>
        {action.label}
      </a>
    );
  }
  return (
    <button type="button" data-part="toast-action" style={ACTION_STYLE} onClick={run}>
      {action.label}
    </button>
  );
}

/**
 * A title is a bold first line (with a separating colon) rather than being
 * dropped, and one action link can be attached to the toast. When neither is
 * present the message is passed through untouched, exactly as before.
 */
function renderContent(
  title: string | undefined,
  message: string,
  action?: NotifyAction,
): ToastContent {
  if (!title && !action) return message;
  return (toast) => (
    <div data-part="toast-body" style={BODY_STYLE}>
      {title ? (
        <strong data-part="toast-title">
          {title}
          {message ? ": " : null}
        </strong>
      ) : null}
      <span data-part="toast-message">{message}</span>
      {action ? renderAction(toast, action) : null}
    </div>
  );
}

/** `positionX`/`positionY` are toaster-level config, not per-toast (they are
 *  omitted from `ToastOptions`), so they must be set on the host. */
export function showNotification(options: NotifyOptions) {
  showToast(renderContent(options.title, options.message, options.action), {
    type: mapColorToVariant(options.color as string),
    duration:
      typeof options.autoClose === "number" ? options.autoClose : options.autoClose === false ? false : 4000,
  });
}

export function showSuccess(title: string, message: string) {
  showToast(message || title, { type: "success", duration: 4000 });
}

export function showError(title: string, message: string, action?: NotifyAction) {
  showToast(renderContent(title, message, action), { type: "error", duration: 5000 });
}

/**
 * Toast host. Mounted once at the app root — `ToastProvider` carries the
 * queue, `Toaster` renders it.
 *
 * The Toaster is portalled to `<body>` instead of rendering inline in the app
 * tree. The app shell (`#app-shell`) sets `contain: paint` plus
 * `overflow-x-clip overflow-y-hidden`, which makes it a containing block and
 * clipping ancestor for fixed/absolute descendants as well as a stacking
 * context. A toast host under such an ancestor loses to app panels no matter
 * how large its numeric z-index is (9999), and is clipped at the shell edge.
 * Portalling keeps the host in the root stacking context, above every in-app
 * panel, with no clipping ancestor.
 */
export function Notifications(props: { children?: JSX.Element }) {
  const { colorScheme } = useColorScheme();
  return (
    <ToastProvider>
      <Portal>
        <Toaster {...POSITION} theme={colorScheme()} limit={4} />
      </Portal>
      {props.children}
    </ToastProvider>
  );
}
