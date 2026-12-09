// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import * as palette from "@/ui/palette";
import { createSignal, type JSX } from "solid-js";
import { PanelModal } from "./PanelModal";

function r(make: () => JSX.Element) {
  return render(() => <UIProvider>{make()}</UIProvider>);
}

/** The element carrying PanelModal's shell style: outer dialog → shell → body slot. */
function shell(): HTMLElement {
  const panel = screen.getByTestId("panel-modal-panel").parentElement?.parentElement;
  if (!(panel instanceof HTMLElement)) throw new Error("panel shell missing");
  return panel;
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("PanelModal", () => {
  test("renders title, children, and actions when open", () => {
    r(() => (
      <PanelModal open title="Desk plan" onClose={() => {}} actions={<button>Apply</button>}>
        <div data-testid="modal-child">body content</div>
      </PanelModal>
    ));
    expect(screen.getByTestId("panel-modal")).toBeInTheDocument();
    expect(screen.getByTestId("panel-modal-title")).toHaveTextContent("Desk plan");
    expect(screen.getByTestId("panel-modal-body")).toBeInTheDocument();
    expect(screen.getByTestId("modal-child")).toHaveTextContent("body content");
    expect(screen.getByTestId("panel-modal-actions")).toHaveTextContent("Apply");
  });

  test("hides the actions bar when no actions are given", () => {
    r(() => (
      <PanelModal open title="Plain" onClose={() => {}}>
        <div>body</div>
      </PanelModal>
    ));
    expect(screen.queryByTestId("panel-modal-actions")).not.toBeInTheDocument();
  });

  test("close X calls onClose", async () => {
    const onClose = vi.fn();
    r(() => (
      <PanelModal open title="Closable" onClose={onClose}>
        <div>body</div>
      </PanelModal>
    ));
    await fireEvent.click(screen.getByTestId("panel-modal-close"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  test("Esc calls onClose", () => {
    const onClose = vi.fn();
    r(() => (
      <PanelModal open title="Escapable" onClose={onClose}>
        <div>body</div>
      </PanelModal>
    ));
    fireEvent.keyDown(screen.getByTestId("panel-modal-title"), { key: "Escape" });
    expect(onClose).toHaveBeenCalled();
  });
});

describe("PanelModal — dialog semantics", () => {
  test("is a modal dialog labelled by its title and described only when a description is given", () => {
    r(() => (
      <PanelModal
        open
        title="Desk plan"
        description="Review the plan before applying"
        onClose={() => {}}
      >
        <div>body</div>
      </PanelModal>
    ));

    const dialog = screen.getByTestId("panel-modal");
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const labelledby = dialog.getAttribute("aria-labelledby");
    expect(labelledby).toBeTruthy();
    expect(document.getElementById(labelledby!)).toHaveTextContent("Desk plan");

    const describedby = dialog.getAttribute("aria-describedby");
    expect(describedby).toBeTruthy();
    expect(document.getElementById(describedby!)).toHaveTextContent("Review the plan before applying");
  });

  test("omits aria-describedby when there is no description", () => {
    r(() => (
      <PanelModal open title="Plain" onClose={() => {}}>
        <div>body</div>
      </PanelModal>
    ));
    expect(screen.getByTestId("panel-modal")).not.toHaveAttribute("aria-describedby");
  });

  test("the scrollable body is a keyboard-reachable named region", () => {
    r(() => (
      <PanelModal open title="Body" onClose={() => {}}>
        <div>body</div>
      </PanelModal>
    ));
    const body = screen.getByTestId("panel-modal-body");
    expect(body).toHaveAttribute("tabindex", "0");
    expect(body).toHaveAttribute("role", "region");
    expect(body).toHaveAccessibleName("Dialog content");
    expect(body.style.overscrollBehavior).toBe("contain");
  });
});

describe("PanelModal — focus and scroll containment", () => {
  test("moves focus into the dialog on open and restores it to the opener on close", async () => {
    function Harness() {
      const [open, setOpen] = createSignal(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>open</button>
          <PanelModal open={open()} title="Focus" onClose={() => setOpen(false)}>
            <button>inside</button>
          </PanelModal>
        </>
      );
    }
    r(() => <Harness />);
    const opener = screen.getByRole("button", { name: "open" });
    opener.focus();
    fireEvent.click(opener);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    expect(document.activeElement).toHaveAttribute("role", "dialog");

    fireEvent.keyDown(document, { key: "Escape" });
    expect(document.activeElement).toBe(opener);
  });

  test("keeps Tab inside the panel and wraps from the last control to the first", () => {
    r(() => (
      <PanelModal open title="Trap" onClose={() => {}} actions={<button>apply</button>}>
        <button>inside</button>
      </PanelModal>
    ));
    const apply = screen.getByRole("button", { name: "apply" });
    apply.focus();
    fireEvent.keyDown(apply, { key: "Tab" });
    expect(document.activeElement).toBe(screen.getByLabelText("close"));
  });

  test("locks page scroll while open and restores the previous value", () => {
    document.body.style.overflow = "auto";
    const { unmount } = r(() => (
      <PanelModal open title="Lock" onClose={() => {}}>
        <div>body</div>
      </PanelModal>
    ));
    expect(document.body.style.overflow).toBe("hidden");
    unmount();
    expect(document.body.style.overflow).toBe("auto");
    document.body.style.overflow = "";
  });
});

describe("PanelModal — elevation and drawer", () => {
  test("paints elevation from the shared dialog shadow token", () => {
    r(() => (
      <PanelModal open title="Elevated" onClose={() => {}}>
        <div>body</div>
      </PanelModal>
    ));
    const shadow = shell().style.boxShadow;
    expect(shadow).toContain(palette.DIALOG_SHADOW);
    expect(shadow).toContain("inset");
  });

  test("drawer variant docks to the right edge with a capped width", () => {
    r(() => (
      <PanelModal open variant="drawer" drawerWidth={480} title="Drawer" onClose={() => {}}>
        <div>body</div>
      </PanelModal>
    ));
    const dialog = screen.getByTestId("panel-modal");
    expect(dialog).toHaveAttribute("data-variant", "drawer");
    expect(dialog.className).toContain("justify-end");
    expect(dialog.className).toContain("items-stretch");

    const panel = shell();
    expect(panel.style.position).toBe("absolute");
    expect(panel.style.right).toBe("0px");
    expect(panel.style.borderRadius).toBe("0px");
    expect(panel.style.maxWidth).toBe("min(480px, 74vw)");
  });
});
