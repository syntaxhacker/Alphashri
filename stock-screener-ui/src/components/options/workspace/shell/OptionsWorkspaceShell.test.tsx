// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { OPTIONS_BG, OPTIONS_TEXT } from "@/ui/palette";
import { OptionsWorkspaceShell, type OptionsView } from "./OptionsWorkspaceShell";

afterEach(cleanup);

const SLOTS = [
  "options-workspace-toolbar-slot",
  "options-workspace-left-slot",
  "options-workspace-center-slot",
  "options-workspace-right-slot",
  "options-workspace-bottom-slot",
] as const;

const TABS: Array<[string, string, OptionsView]> = [
  ["options-view-tab-build", "Build", "build"],
  ["options-view-tab-positions", "Positions", "positions"],
  ["options-view-tab-replay", "Options replay", "replay"],
  ["options-view-tab-analytics", "Analytics", "analytics"],
];

const NON_BUILD_VIEWS: OptionsView[] = ["positions", "replay", "analytics"];

function renderShell(onViewChange = vi.fn(), view: OptionsView = "build") {
  return renderWithProviders(() => (
    <OptionsWorkspaceShell
      toolbar={<div data-testid="slot-toolbar">Toolbar</div>}
      leftRail={<div data-testid="slot-left">Left</div>}
      center={<div data-testid="slot-center">Center</div>}
      right={<div data-testid="slot-right">Right</div>}
      bottom={<div data-testid="slot-bottom">Bottom</div>}
      view={view}
      onViewChange={onViewChange}
    />
  ));
}

describe("OptionsWorkspaceShell", () => {
  it.each([1600, 390])("renders every slot and all four view tabs at %ipx", (width) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    renderShell();

    for (const id of SLOTS) expect(screen.getByTestId(id)).toBeInTheDocument();
    for (const [id, label] of TABS) expect(screen.getByTestId(id)).toHaveTextContent(label);
    expect(screen.getByTestId("options-view-tab-build")).toHaveAttribute("aria-selected", "true");
  });

  it("carries both breakpoint layouts without a page-level horizontal scroll", () => {
    const { container } = renderShell();
    const root = screen.getByTestId("options-workspace-shell");
    const content = screen.getByTestId("options-workspace-content");

    expect(root.className).toContain("h-[100dvh]");
    expect(root.className).toContain("min-h-0");
    expect(root.className).toContain("overflow-hidden");
    expect(root).toHaveStyle({ "background-color": OPTIONS_BG, color: OPTIONS_TEXT });
    expect(content.className).toContain("grid-cols-1");
    expect(content.className).toContain("lg:grid-cols-[220px_minmax(0,1fr)_560px]");
    expect(content.className).toContain("overflow-y-auto");
    expect(content.className).toContain("lg:overflow-hidden");

    for (const node of Array.from(container.querySelectorAll("*"))) {
      const cls = node.getAttribute("class") ?? "";
      for (const banned of ["w-screen", "min-w-screen", "100vw", "overflow-x-auto", "overflow-x-scroll"]) {
        expect(cls, `<${node.tagName} class="${cls}">`).not.toContain(banned);
      }
    }
  });

  it("fits the center slot above the 390 bottom strip and keeps the desktop row contract", () => {
    renderShell();
    const center = screen.getByTestId("options-workspace-center-slot");
    const classes = center.className.split(/\s+/);

    expect(classes).toContain("order-1");
    expect(classes).toContain("flex");
    expect(classes).toContain("flex-col");
    // 340px floor gives the 390 payoff surface a real ~220px plot box while
    // still fitting the ~264px content window above the fixed bottom strip.
    expect(classes).toContain("min-h-[340px]");
    expect(classes).not.toContain("min-h-[260px]");
    expect(classes).toContain("lg:order-2");
    expect(classes).toContain("lg:min-h-0");
    expect(classes).toContain("lg:overflow-hidden");
    expect(classes).not.toContain("lg:block");
    expect(classes).not.toContain("overflow-hidden");
    expect(classes).not.toContain("self-stretch");
    expect(classes.filter((name) => name.startsWith("h-") || name.startsWith("lg:h-"))).toEqual([]);
    expect(center).toContainElement(screen.getByTestId("slot-center"));
  });

  it("gives the left slot a mobile height floor and keeps the desktop flex contract", () => {
    renderShell();
    const left = screen.getByTestId("options-workspace-left-slot");
    const classes = left.className.split(/\s+/);

    expect(classes).toContain("order-3");
    expect(classes).toContain("flex");
    expect(classes).toContain("flex-col");
    expect(classes).toContain("min-h-[260px]");
    expect(classes).toContain("min-w-0");
    expect(classes).toContain("lg:order-1");
    expect(classes).toContain("lg:min-h-0");
    expect(classes).toContain("lg:overflow-hidden");
    expect(classes).not.toContain("lg:block");
    expect(classes).not.toContain("overflow-hidden");
    expect(left).toContainElement(screen.getByTestId("slot-left"));
  });

  it("gives the right slot a mobile height floor that contains chain and legs", () => {
    renderShell();
    const right = screen.getByTestId("options-workspace-right-slot");
    const classes = right.className.split(/\s+/);

    expect(classes).toContain("order-2");
    expect(classes).toContain("flex");
    expect(classes).toContain("flex-col");
    expect(classes).toContain("min-h-[628px]");
    expect(classes).toContain("min-w-0");
    expect(classes).toContain("lg:order-3");
    expect(classes).toContain("lg:min-h-0");
    expect(classes).toContain("lg:overflow-hidden");
    expect(classes).not.toContain("lg:block");
    expect(classes).not.toContain("overflow-hidden");
    expect(right).toContainElement(screen.getByTestId("slot-right"));
  });

  it("shows a mobile chain hint in Build that scrolls to the right slot", () => {
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, "scrollIntoView", {
      configurable: true,
      value: scrollIntoView,
    });
    renderShell();

    const hint = screen.getByTestId("options-workspace-chain-hint");
    const classes = hint.className.split(/\s+/);
    expect(classes).toContain("order-0");
    expect(classes).toContain("lg:hidden");
    const link = screen.getByTestId("options-workspace-chain-link");
    expect(link).toHaveTextContent("Option chain below");
    expect(hint).toContainElement(link);

    fireEvent.click(link);
    expect(scrollIntoView).toHaveBeenCalledWith({ block: "start" });
    expect(document.getElementById("options-workspace-right-slot")).toBe(
      screen.getByTestId("options-workspace-right-slot"),
    );
  });

  it("hides the chain hint outside Build, where the right slot is hidden", () => {
    renderShell(vi.fn(), "analytics");

    expect(screen.queryByTestId("options-workspace-chain-hint")).not.toBeInTheDocument();
    expect(screen.queryByTestId("options-workspace-chain-link")).not.toBeInTheDocument();
  });

  it("keeps one page-level scroller with the bottom slot outside it", () => {
    const { container } = renderShell();
    const root = screen.getByTestId("options-workspace-shell");
    const content = screen.getByTestId("options-workspace-content");
    const bottom = screen.getByTestId("options-workspace-bottom-slot");
    const classes = content.className.split(/\s+/);

    expect(classes).toContain("flex-1");
    expect(classes).toContain("min-h-0");
    expect(classes).toContain("overflow-y-auto");
    expect(classes).toContain("lg:overflow-hidden");
    expect(classes.filter((name) => name.startsWith("overflow-"))).toEqual(["overflow-y-auto"]);
    expect(container.querySelectorAll('[data-testid="options-workspace-content"]')).toHaveLength(1);
    expect(screen.getByTestId("options-workspace-center-slot").className).toContain("order-1");
    expect(screen.getByTestId("options-workspace-right-slot").className).toContain("order-2");
    expect(screen.getByTestId("options-workspace-left-slot").className).toContain("order-3");
    expect(bottom.parentElement).toBe(root);
    expect(content).not.toContainElement(bottom);
    expect(bottom).toContainElement(screen.getByTestId("slot-bottom"));
  });

  it.each([390, 1600])(
    "gives every non-build view one full-width, full-height pane at %ipx",
    (width) => {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
      for (const view of NON_BUILD_VIEWS) {
        const { unmount } = renderShell(vi.fn(), view);
        const content = screen.getByTestId("options-workspace-content");
        const classes = content.className.split(/\s+/);

        expect(classes).toContain("grid-cols-1");
        expect(classes).toContain("grid-rows-1");
        expect(classes).not.toContain("lg:grid-cols-[220px_minmax(0,1fr)_560px]");
        expect(classes).toContain("min-h-0");
        expect(classes).toContain("flex-1");

        const center = screen.getByTestId("options-workspace-center-slot");
        const centerClasses = center.className.split(/\s+/);
        expect(centerClasses).toContain("h-full");
        expect(centerClasses).toContain("self-stretch");
        expect(centerClasses).toContain("min-h-[420px]");
        expect(center).toContainElement(screen.getByTestId("slot-center"));

        for (const id of ["options-workspace-left-slot", "options-workspace-right-slot"]) {
          expect(screen.getByTestId(id).className.split(/\s+/)).toContain("hidden");
        }
        unmount();
      }
    },
  );

  it("switches between the three-column grid and the single pane with the controlled view", () => {
    let setView: (view: OptionsView) => void = () => undefined;
    function Controlled() {
      const [view, update] = createSignal<OptionsView>("build");
      setView = update;
      return (
        <OptionsWorkspaceShell
          toolbar={<div>Toolbar</div>}
          leftRail={<div>Left</div>}
          center={<div>Center</div>}
          right={<div>Right</div>}
          view={view()}
          onViewChange={update}
        />
      );
    }
    renderWithProviders(() => <Controlled />);
    const content = screen.getByTestId("options-workspace-content");
    const left = screen.getByTestId("options-workspace-left-slot");

    expect(content.className).toContain("lg:grid-cols-[220px_minmax(0,1fr)_560px]");
    expect(content.className).not.toContain("grid-rows-1");
    expect(left.className.split(/\s+/)).not.toContain("hidden");

    setView("analytics");
    expect(content.className).toContain("grid-rows-1");
    expect(content.className).not.toContain("lg:grid-cols-[220px_minmax(0,1fr)_560px]");
    expect(left.className.split(/\s+/)).toContain("hidden");

    setView("build");
    expect(content.className).toContain("lg:grid-cols-[220px_minmax(0,1fr)_560px]");
    expect(content.className).not.toContain("grid-rows-1");
    expect(left.className.split(/\s+/)).not.toContain("hidden");
  });

  it("emits the clicked view instead of switching tabs internally", () => {
    const onViewChange = vi.fn();
    renderShell(onViewChange);

    fireEvent.click(screen.getByTestId("options-view-tab-analytics"));
    expect(onViewChange).toHaveBeenCalledWith("analytics");
    expect(onViewChange).toHaveBeenCalledTimes(1);
  });

  it("reflects a controlled view change on the tabs", () => {
    let setView: (view: OptionsView) => void = () => undefined;
    function Controlled() {
      const [view, update] = createSignal<OptionsView>("build");
      setView = update;
      return (
        <OptionsWorkspaceShell
          toolbar={<div data-testid="slot-toolbar">Toolbar</div>}
          center={<div data-testid="slot-center">Center</div>}
          view={view()}
          onViewChange={update}
        />
      );
    }
    renderWithProviders(() => <Controlled />);

    setView("replay");
    expect(screen.getByTestId("options-view-tab-replay")).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("options-view-tab-build")).toHaveAttribute("aria-selected", "false");
  });
});
