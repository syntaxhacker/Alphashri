// @vitest-environment happy-dom
import { createSignal } from "solid-js";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { describe, expect, test, vi } from "vitest";
import { Tabs } from "./Tabs";

describe("Tabs", () => {
  test("with no active tab the first enabled tab is the tab stop", () => {
    render(() => (
      <Tabs>
        <Tabs.List>
          <Tabs.Tab value="a" disabled>
            Alpha
          </Tabs.Tab>
          <Tabs.Tab value="b">Beta</Tabs.Tab>
          <Tabs.Tab value="c">Gamma</Tabs.Tab>
        </Tabs.List>
      </Tabs>
    ));
    const tabs = screen.getAllByRole("tab");
    // All -1 would make the strip unreachable by keyboard.
    expect(tabs[0]).toHaveAttribute("tabindex", "-1");
    expect(tabs[1]).toHaveAttribute("tabindex", "0");
    expect(tabs[2]).toHaveAttribute("tabindex", "-1");
  });

  test("the active tab owns the tab stop once selected", () => {
    render(() => (
      <Tabs value="c">
        <Tabs.List>
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
          <Tabs.Tab value="b">Beta</Tabs.Tab>
          <Tabs.Tab value="c">Gamma</Tabs.Tab>
        </Tabs.List>
      </Tabs>
    ));
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.getAttribute("tabindex"))).toEqual(["-1", "-1", "0"]);
  });

  test("the list inherits its orientation from the Tabs context", () => {
    render(() => (
      <Tabs defaultValue="a" orientation="vertical">
        <Tabs.List data-testid="list">
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
        </Tabs.List>
      </Tabs>
    ));
    const list = screen.getByTestId("list");
    expect(list).toHaveAttribute("aria-orientation", "vertical");
    expect(list.className).toContain("flex-col");
  });

  test("exposes tablist/tab/tabpanel roles and selects the default tab", () => {
    render(() => (
      <Tabs defaultValue="a" data-testid="tabs">
        <Tabs.List data-testid="list" aria-label="Sections">
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
          <Tabs.Tab value="b">Beta</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="a" data-testid="panel-a">Panel A</Tabs.Panel>
        <Tabs.Panel value="b" data-testid="panel-b">Panel B</Tabs.Panel>
      </Tabs>
    ));

    const list = screen.getByTestId("list");
    expect(list).toHaveAttribute("role", "tablist");
    expect(list).toHaveAttribute("aria-label", "Sections");
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["Alpha", "Beta"]);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(tabs[1]).toHaveAttribute("aria-selected", "false");
    expect(screen.getByTestId("panel-a")).toHaveAttribute("role", "tabpanel");
    expect(screen.getByTestId("panel-a")).not.toHaveProperty("hidden", true);
    expect(screen.queryByTestId("panel-b")).toBeNull();
  });

  test("clicking a tab selects it in the uncontrolled branch and reports its value", () => {
    const onChange = vi.fn();
    render(() => (
      <Tabs defaultValue="a" onChange={onChange}>
        <Tabs.List>
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
          <Tabs.Tab value="b">Beta</Tabs.Tab>
        </Tabs.List>
      </Tabs>
    ));

    const beta = screen.getByRole("tab", { name: "Beta" });
    fireEvent.click(beta);

    expect(onChange).toHaveBeenCalledWith("b");
    expect(beta).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "Alpha" })).toHaveAttribute("aria-selected", "false");
  });

  test("a controlled tab does not change selection until the value prop changes", () => {
    const [value, setValue] = createSignal<string | null>("a");
    const onChange = vi.fn();
    render(() => (
      <Tabs value={value()} onChange={onChange}>
        <Tabs.List>
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
          <Tabs.Tab value="b">Beta</Tabs.Tab>
        </Tabs.List>
      </Tabs>
    ));

    const beta = screen.getByRole("tab", { name: "Beta" });
    fireEvent.click(beta);
    expect(onChange).toHaveBeenCalledWith("b");
    expect(beta).toHaveAttribute("aria-selected", "false");

    setValue("b");
    expect(beta).toHaveAttribute("aria-selected", "true");
  });

  test("arrow, Home and End keys activate the newly focused enabled tab", () => {
    const onChange = vi.fn();
    render(() => (
      <Tabs defaultValue="a" onChange={onChange}>
        <Tabs.List>
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
          <Tabs.Tab value="locked" disabled>Locked</Tabs.Tab>
          <Tabs.Tab value="b">Beta</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="a" data-testid="panel-a">Panel A</Tabs.Panel>
        <Tabs.Panel value="b" data-testid="panel-b">Panel B</Tabs.Panel>
      </Tabs>
    ));

    const [alpha, locked, beta] = screen.getAllByRole("tab");
    expect(locked).toBeDisabled();
    alpha.focus();

    fireEvent.keyDown(alpha, { key: "ArrowRight" });
    expect(document.activeElement).toBe(beta);
    expect(beta).toHaveAttribute("aria-selected", "true");
    expect(alpha).toHaveAttribute("aria-selected", "false");
    expect(screen.queryByTestId("panel-a")).toBeNull();
    expect(screen.getByTestId("panel-b")).toBeInTheDocument();

    fireEvent.keyDown(beta, { key: "ArrowRight" });
    expect(document.activeElement).toBe(alpha);
    expect(alpha).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(alpha, { key: "End" });
    expect(document.activeElement).toBe(beta);
    expect(beta).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(beta, { key: "Home" });
    expect(document.activeElement).toBe(alpha);
    expect(alpha).toHaveAttribute("aria-selected", "true");

    expect(locked).toHaveAttribute("aria-selected", "false");
    expect(onChange.mock.calls.map(([value]) => value)).toEqual(["b", "a", "b", "a"]);
  });

  test("keyboard activation reports the value but keeps a controlled tab unchanged until value updates", () => {
    const [value, setValue] = createSignal<string | null>("a");
    const onChange = vi.fn();
    render(() => (
      <Tabs value={value()} onChange={onChange}>
        <Tabs.List>
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
          <Tabs.Tab value="b">Beta</Tabs.Tab>
        </Tabs.List>
      </Tabs>
    ));

    const [alpha, beta] = screen.getAllByRole("tab");
    alpha.focus();

    fireEvent.keyDown(alpha, { key: "ArrowRight" });
    expect(document.activeElement).toBe(beta);
    expect(onChange).toHaveBeenCalledWith("b");
    expect(alpha).toHaveAttribute("aria-selected", "true");
    expect(beta).toHaveAttribute("aria-selected", "false");

    setValue("b");
    expect(beta).toHaveAttribute("aria-selected", "true");
    expect(alpha).toHaveAttribute("aria-selected", "false");
  });

  test("vertical orientation uses Up/Down arrows and ignores Left/Right", () => {
    const onChange = vi.fn();
    render(() => (
      <Tabs defaultValue="a" orientation="vertical" onChange={onChange}>
        <Tabs.List orientation="vertical" data-testid="list">
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
          <Tabs.Tab value="locked" disabled>Locked</Tabs.Tab>
          <Tabs.Tab value="b">Beta</Tabs.Tab>
        </Tabs.List>
      </Tabs>
    ));

    expect(screen.getByTestId("list")).toHaveAttribute("aria-orientation", "vertical");
    const [alpha, locked, beta] = screen.getAllByRole("tab");
    alpha.focus();

    fireEvent.keyDown(alpha, { key: "ArrowRight" });
    expect(document.activeElement).toBe(alpha);
    expect(onChange).not.toHaveBeenCalled();

    fireEvent.keyDown(alpha, { key: "ArrowDown" });
    expect(document.activeElement).toBe(beta);
    expect(beta).toHaveAttribute("aria-selected", "true");
    expect(alpha).toHaveAttribute("aria-selected", "false");
    expect(onChange).toHaveBeenCalledWith("b");

    fireEvent.keyDown(beta, { key: "ArrowDown" });
    expect(document.activeElement).toBe(alpha);
    expect(alpha).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(alpha, { key: "ArrowUp" });
    expect(document.activeElement).toBe(beta);
    expect(beta).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(beta, { key: "Home" });
    expect(document.activeElement).toBe(alpha);
    fireEvent.keyDown(alpha, { key: "End" });
    expect(document.activeElement).toBe(beta);

    expect(locked).toHaveAttribute("aria-selected", "false");
    expect(onChange.mock.calls.map(([value]) => value)).toEqual(["b", "a", "b", "a", "b"]);
  });

  test("vertical ArrowDown/ArrowUp activate the matching panel", () => {
    render(() => (
      <Tabs defaultValue="a" orientation="vertical">
        <Tabs.List orientation="vertical">
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
          <Tabs.Tab value="b">Beta</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="a" data-testid="vertical-panel-a">Panel A</Tabs.Panel>
        <Tabs.Panel value="b" data-testid="vertical-panel-b">Panel B</Tabs.Panel>
      </Tabs>
    ));

    const [alpha, beta] = screen.getAllByRole("tab");
    alpha.focus();
    fireEvent.keyDown(alpha, { key: "ArrowDown" });
    expect(beta).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("vertical-panel-b")).not.toHaveProperty("hidden", true);

    fireEvent.keyDown(beta, { key: "ArrowUp" });
    expect(alpha).toHaveAttribute("aria-selected", "true");
    expect(screen.getByTestId("vertical-panel-a")).not.toHaveProperty("hidden", true);
  });

  test("custom ids on both halves keep the ARIA linkage", () => {
    render(() => (
      <Tabs defaultValue="a">
        <Tabs.List>
          <Tabs.Tab value="a" id="my-tab">Alpha</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="a" id="my-panel">Panel A</Tabs.Panel>
      </Tabs>
    ));

    const tab = screen.getByRole("tab", { name: "Alpha" });
    const panel = screen.getByRole("tabpanel");
    expect(tab).toHaveAttribute("id", "my-tab");
    expect(tab).toHaveAttribute("aria-controls", "my-panel");
    expect(panel).toHaveAttribute("id", "my-panel");
    expect(panel).toHaveAttribute("aria-labelledby", "my-tab");
  });

  test("a custom id on one half is honoured by the other half's ARIA link", () => {
    render(() => (
      <Tabs defaultValue="a">
        <Tabs.List>
          <Tabs.Tab value="a" id="only-tab">Alpha</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="a" data-testid="panel">Panel A</Tabs.Panel>
      </Tabs>
    ));

    const tab = screen.getByRole("tab", { name: "Alpha" });
    const panel = screen.getByTestId("panel");
    expect(tab).toHaveAttribute("id", "only-tab");
    expect(tab).toHaveAttribute("aria-controls", panel.id);
    expect(panel).toHaveAttribute("aria-labelledby", "only-tab");
  });

  test("a custom panel id is honoured by the tab's aria-controls", () => {
    render(() => (
      <Tabs defaultValue="a">
        <Tabs.List>
          <Tabs.Tab value="a" data-testid="tab">Alpha</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="a" id="only-panel">Panel A</Tabs.Panel>
      </Tabs>
    ));

    const tab = screen.getByTestId("tab");
    const panel = screen.getByRole("tabpanel");
    expect(panel).toHaveAttribute("id", "only-panel");
    expect(tab).toHaveAttribute("aria-controls", "only-panel");
    expect(panel).toHaveAttribute("aria-labelledby", tab.id);
  });

  test("values that sanitize alike still get distinct ids", () => {
    render(() => (
      <Tabs defaultValue="a b">
        <Tabs.List>
          <Tabs.Tab value="a b" data-testid="tab-space">Space</Tabs.Tab>
          <Tabs.Tab value="a/b" data-testid="tab-slash">Slash</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="a b" keepMounted data-testid="panel-space">Space panel</Tabs.Panel>
        <Tabs.Panel value="a/b" keepMounted data-testid="panel-slash">Slash panel</Tabs.Panel>
      </Tabs>
    ));

    const tabSpace = screen.getByTestId("tab-space");
    const tabSlash = screen.getByTestId("tab-slash");
    const panelSpace = screen.getByTestId("panel-space");
    const panelSlash = screen.getByTestId("panel-slash");
    expect(new Set([tabSpace.id, tabSlash.id, panelSpace.id, panelSlash.id]).size).toBe(4);
    expect(tabSpace).toHaveAttribute("aria-controls", panelSpace.id);
    expect(tabSlash).toHaveAttribute("aria-controls", panelSlash.id);
    expect(panelSpace).toHaveAttribute("aria-labelledby", tabSpace.id);
    expect(panelSlash).toHaveAttribute("aria-labelledby", tabSlash.id);
  });

  test("tabs and panels share stable ids via aria-controls and aria-labelledby", () => {
    render(() => (
      <Tabs defaultValue="a">
        <Tabs.List>
          <Tabs.Tab value="a" data-testid="tab-a">Alpha</Tabs.Tab>
          <Tabs.Tab value="b" data-testid="tab-b">Beta</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="a" data-testid="panel-a">Panel A</Tabs.Panel>
        <Tabs.Panel value="b" keepMounted data-testid="panel-b">Panel B</Tabs.Panel>
      </Tabs>
    ));

    const tabA = screen.getByTestId("tab-a");
    const tabB = screen.getByTestId("tab-b");
    const panelA = screen.getByTestId("panel-a");
    const panelB = screen.getByTestId("panel-b");
    const ids = [tabA.id, tabB.id, panelA.id, panelB.id];

    expect(ids.every(Boolean)).toBe(true);
    expect(new Set(ids).size).toBe(4);
    expect(tabA).toHaveAttribute("aria-controls", panelA.id);
    expect(tabB).toHaveAttribute("aria-controls", panelB.id);
    expect(panelA).toHaveAttribute("aria-labelledby", tabA.id);
    expect(panelB).toHaveAttribute("aria-labelledby", tabB.id);
    expect(panelB).toHaveProperty("hidden", true);
  });

  test("unimplemented Tabs props are not emitted as DOM attributes", () => {
    const legacyProps = {
      variant: "pills",
      color: "primary",
      activateOnFocus: false,
      loop: false,
    } as Record<string, unknown>;
    render(() => (
      <Tabs
        defaultValue="a"
        {...legacyProps}
        data-testid="tabs"
      >
        <Tabs.List data-testid="list" aria-label="Sections">
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
        </Tabs.List>
      </Tabs>
    ));

    const wrapper = screen.getByTestId("tabs");
    expect(wrapper).not.toHaveAttribute("variant");
    expect(wrapper).not.toHaveAttribute("color");
    expect(wrapper).not.toHaveAttribute("activateonfocus");
    expect(wrapper).not.toHaveAttribute("loop");
    expect(wrapper).toHaveAttribute("data-testid", "tabs");
    expect(screen.getByTestId("list")).toHaveAttribute("aria-label", "Sections");
  });

  test("a disabled tab cannot be selected by click", () => {
    const onChange = vi.fn();
    render(() => (
      <Tabs defaultValue="a" onChange={onChange}>
        <Tabs.List>
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
          <Tabs.Tab value="locked" disabled>Locked</Tabs.Tab>
        </Tabs.List>
      </Tabs>
    ));

    fireEvent.click(screen.getByRole("tab", { name: "Locked" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("tab", { name: "Alpha" })).toHaveAttribute("aria-selected", "true");
  });

  test("keepMounted panels stay in the DOM but are hidden when inactive", () => {
    render(() => (
      <Tabs defaultValue="a">
        <Tabs.List>
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
          <Tabs.Tab value="b">Beta</Tabs.Tab>
        </Tabs.List>
        <Tabs.Panel value="b" keepMounted data-testid="panel-b">Panel B</Tabs.Panel>
      </Tabs>
    ));

    const panel = screen.getByTestId("panel-b");
    expect(panel).toHaveTextContent("Panel B");
    expect(panel).toHaveProperty("hidden", true);
  });

  test("tabs are explicit type=button so they never submit a surrounding form", () => {
    render(() => (
      <Tabs defaultValue="a">
        <Tabs.List>
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
        </Tabs.List>
      </Tabs>
    ));

    expect(screen.getByRole("tab", { name: "Alpha" })).toHaveAttribute("type", "button");
  });

  test("the active tab exposes data-active for styling and the rest do not", () => {
    render(() => (
      <Tabs defaultValue="a">
        <Tabs.List>
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
          <Tabs.Tab value="b">Beta</Tabs.Tab>
        </Tabs.List>
      </Tabs>
    ));

    expect(screen.getByRole("tab", { name: "Alpha" })).toHaveAttribute("data-active", "true");
    expect(screen.getByRole("tab", { name: "Beta" })).not.toHaveAttribute("data-active");
  });

  test("the active tab carries the shared selected wash + ink on top of the indicator", () => {
    render(() => (
      <Tabs defaultValue="a">
        <Tabs.List>
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
          <Tabs.Tab value="b">Beta</Tabs.Tab>
        </Tabs.List>
      </Tabs>
    ));

    const alpha = screen.getByRole("tab", { name: "Alpha" });
    const beta = screen.getByRole("tab", { name: "Beta" });
    expect(alpha.className).toContain("bg-fin-primary/12");
    expect(alpha.className).toContain("text-fin-primary");
    expect(alpha.className).toContain("border-fin-primary");
    expect(beta.className).not.toContain("bg-fin-primary/12");
    expect(beta.className).toContain("hover:bg-fin-surface-alt");
    expect(beta.className).not.toContain("hover:bg-fin-primary");
  });

  test("keyboard focus is a ring, never the selected wash", () => {
    render(() => (
      <Tabs defaultValue="a">
        <Tabs.List>
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
        </Tabs.List>
      </Tabs>
    ));

    const alpha = screen.getByRole("tab", { name: "Alpha" });
    expect(alpha.className).toContain("focus-visible:ring-2");
    expect(alpha.className).toContain("focus-visible:ring-[var(--color-fin-state-focus)]");
    expect(alpha.className).toContain("focus-visible:ring-offset-2");
    expect(alpha.className.split(" ").filter((c) => c.startsWith("ring-"))).toEqual([]);
  });

  test("horizontal strips are the ARIA default and vertical strips move the rule to the right edge", () => {
    render(() => (
      <Tabs defaultValue="a">
        <Tabs.List data-testid="horizontal">
          <Tabs.Tab value="a">Alpha</Tabs.Tab>
        </Tabs.List>
        <Tabs.List orientation="vertical" data-testid="vertical">
          <Tabs.Tab value="b">Beta</Tabs.Tab>
        </Tabs.List>
      </Tabs>
    ));

    const horizontal = screen.getByTestId("horizontal");
    expect(horizontal).not.toHaveAttribute("aria-orientation");
    expect(horizontal).toHaveClass("border-b");
    expect(horizontal).not.toHaveClass("border-r");

    const vertical = screen.getByTestId("vertical");
    expect(vertical).toHaveAttribute("aria-orientation", "vertical");
    expect(vertical).toHaveClass("border-r");
    expect(vertical).not.toHaveClass("border-b");
  });
});
