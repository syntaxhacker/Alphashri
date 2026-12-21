// @vitest-environment happy-dom
import { cleanup, render } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { NotificationContainer } from "./NotificationContainer";
import {
  addNotification,
  clearAllNotifications,
} from "../../state/store/notificationsSlice";

const stack = () =>
  document.querySelector<HTMLElement>('[data-testid="notification-container"]');

describe("NotificationContainer", () => {
  beforeEach(() => {
    clearAllNotifications();
    // duration 0 = no auto-dismiss timer, so the assertion is about placement.
    addNotification({ type: "error", message: "Backtest failed", duration: 0 });
  });

  afterEach(() => {
    cleanup();
    clearAllNotifications();
  });

  it("portals to <body>, outside any clipping or stacking ancestor", () => {
    const { container } = render(() => (
      <div
        data-testid="app-shell-clip"
        style={{ contain: "paint", overflow: "hidden", transform: "translateZ(0)" }}
      >
        <UIProvider>
          <NotificationContainer />
        </UIProvider>
      </div>
    ));

    const el = stack();
    expect(el).not.toBeNull();
    expect(document.body.contains(el)).toBe(true);
    // Portalled out of the app shell: no shell ancestor can clip the stack or
    // trap its z-index in a lower stacking context.
    expect(container.contains(el)).toBe(false);
    expect(el!.closest('[data-testid="app-shell-clip"]')).toBeNull();
    // Every ancestor between the stack and <body> is clip- and transform-free.
    for (let node = el!.parentElement; node && node !== document.body; node = node.parentElement) {
      expect(node.style.contain).not.toContain("paint");
      expect(node.style.overflow).not.toBe("hidden");
      expect(node.style.transform).toBe("");
    }
  });
});
