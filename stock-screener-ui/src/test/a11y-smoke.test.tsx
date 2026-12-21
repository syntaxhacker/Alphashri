// @vitest-environment happy-dom
/**
 * Design-system accessibility smoke gate.
 *
 * axe-core is already installed transitively via `@storybook/addon-a11y`
 * (axe-core 4.14.1 in node_modules) — no new dependency is added here. It runs
 * in happy-dom: the DOM is real enough for axe's ARIA/name/role rules, and this
 * file asserts that the rules actually executed rather than silently skipped.
 *
 * What this gate cannot cover: happy-dom has no layout or rendering pipeline,
 * so real colour contrast, visible focus, keyboard focus order/trap and screen
 * reader output still need a browser/manual pass (Storybook a11y addon,
 * Playwright + axe, keyboard walkthrough).
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import axe from "axe-core";
import { afterEach, describe, expect, test } from "vitest";
import { Accordion } from "@/ui/data-display/Accordion";
import { Menu } from "@/ui/data-display/Menu";
import { Tab, Tabs, TabsList, TabsPanel } from "@/ui/data-display/Tabs";
import { Tree } from "@/ui/data-display/Tree";
import { DatePicker } from "@/ui/dates/DatePicker";
import { Alert } from "@/ui/feedback/Alert";
import { Button } from "@/ui/inputs/Button";
import { MultiSelect } from "@/ui/inputs/MultiSelect";
import { Select } from "@/ui/inputs/Select";
import { Switch } from "@/ui/inputs/Switch";
import { TextInput } from "@/ui/inputs/TextInput";
import { Modal } from "@/ui/overlay/Modal";
import { Popover, PopoverDropdown, PopoverTarget } from "@/ui/overlay/Popover";

// The global setup already cleans up, but keep this file self-contained so it
// is hermetic even if run with a different setup config.
afterEach(cleanup);

/** Modal is rendered separately: its open state intentionally makes background inert. */
function renderModal() {
  return render(() => (
    <Modal opened onClose={() => undefined} title="Order details" data-testid="smoke-modal">
      <Button data-testid="smoke-confirm">Confirm</Button>
    </Modal>
  ));
}

/** One composite render exercises the background contract states. */
function renderSmoke() {
  return render(() => (
    <div>
      <Button data-testid="smoke-button">Save changes</Button>
      <TextInput
        data-testid="smoke-ticker"
        id="smoke-ticker-input"
        label="Ticker symbol"
        error="Ticker is required"
      />
      <Select
        label="Exchange"
        data={[
          { value: "nse", label: "NSE" },
          { value: "bse", label: "BSE" },
        ]}
      />
      <Tabs defaultValue="overview">
        <TabsList {...({ "aria-label": "Market sections" } as Record<string, unknown>)}>
          <Tab value="overview">Overview</Tab>
          <Tab value="flow">Flow</Tab>
        </TabsList>
        <TabsPanel value="overview">Regime: trend</TabsPanel>
      </Tabs>
      <Alert title="Heads up">Prices are delayed</Alert>
    </div>
  ));
}

/**
 * Known baseline exceptions: axe rule id -> reason it is tolerated.
 * Empty today: the composite, Modal and the widened primitive matrix all
 * produce zero serious/critical violations. A future exception must be named
 * here with a reason and a narrow selector; never disable the whole suite or
 * lower the impact threshold to hide it.
 */
const KNOWN_BASELINE_EXCEPTIONS: Readonly<Record<string, string>> = Object.freeze({});

/** WCAG 2.0/2.1 A+AA — the same bar as the Storybook a11y addon's default. */
const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

describe("design-system a11y smoke", () => {
  test("semantic contracts hold for Button, TextInput(error), Select, Tabs, Alert and Modal", () => {
    const { container } = renderSmoke();

    // Button: native control with a text name.
    const button = screen.getByTestId("smoke-button");
    expect(button.tagName).toBe("BUTTON");
    expect(button).toHaveAttribute("type", "button");
    expect(screen.getByRole("button", { name: "Save changes" })).toBe(button);

    // TextInput with error: labelled, aria-invalid, describedby -> the message.
    const ticker = screen.getByRole("textbox", { name: "Ticker symbol" });
    expect(ticker).toHaveAttribute("aria-invalid", "true");
    const describedBy = ticker.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    const messages = (describedBy ?? "").split(/\s+/).filter(Boolean).map((id) => container.querySelector(`[id="${id}"]`));
    expect(messages).not.toContain(null);
    expect(messages.map((node) => node?.textContent).join(" ")).toContain("Ticker is required");

    // Select: native combobox named by its <label>, options exposed.
    const exchange = screen.getByRole("combobox", { name: "Exchange" });
    expect(exchange.tagName).toBe("SELECT");
    expect(screen.getByRole("option", { name: "NSE" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "BSE" })).toBeInTheDocument();

    // Tabs: named tablist, labelled tabs, exactly one selected/tabbable tab,
    // and a panel for the selected tab.
    const tablist = screen.getByRole("tablist", { name: "Market sections" });
    const tabs = screen.getAllByRole("tab");
    expect(tabs).toHaveLength(2);
    expect(tablist.contains(tabs[0])).toBe(true);
    expect(tabs[0]).toHaveAttribute("aria-selected", "true");
    expect(tabs[0]).toHaveAttribute("tabindex", "0");
    expect(tabs[1]).toHaveAttribute("aria-selected", "false");
    expect(tabs[1]).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("tabpanel")).toHaveTextContent("Regime: trend");

    // Alert: announced via role=alert with its title and body.
    const alert = screen.getByRole("alert");
    expect(alert).toHaveTextContent("Heads up");
    expect(alert).toHaveTextContent("Prices are delayed");

    // Modal is rendered alone because its open state intentionally makes the
    // background inert; keeping it in the composite would hide every control.
    cleanup();
    renderModal();
    const dialog = screen.getByRole("dialog", { name: "Order details" });
    expect(dialog).toHaveAttribute("aria-modal", "true");
    const close = screen.getByRole("button", { name: "close" });
    expect(dialog.contains(close)).toBe(true);
    expect(close).not.toBeDisabled();
    expect(close.tabIndex).toBeGreaterThanOrEqual(0);
    close.focus();
    expect(document.activeElement).toBe(close);
  });

  test("axe: zero serious/critical WCAG A/AA violations across the rendered states", async () => {
    const { container } = renderSmoke();
    const result = await axe.run(container, {
      runOnly: { type: "tag", values: [...WCAG_TAGS] },
    });

    // Modal is a separate axe target because its open state makes the app
    // background inert, which legitimately hides the composite controls.
    cleanup();
    const modal = renderModal();
    const modalResult = await axe.run(modal.container, {
      runOnly: { type: "tag", values: [...WCAG_TAGS] },
    });

    const results = [result, modalResult];
    // Guard against a false green: axe must have actually executed core rules.
    const executedRules = results.flatMap((r) => [
      ...r.passes,
      ...r.violations,
      ...r.incomplete,
    ]).map((check) => check.id);
    expect(executedRules.length).toBeGreaterThan(10);
    expect(executedRules).toContain("button-name");

    const gated = results.flatMap((r) => r.violations).filter(
      (violation) => violation.impact === "serious" || violation.impact === "critical",
    );
    const unexpected = gated
      .filter((violation) => !(violation.id in KNOWN_BASELINE_EXCEPTIONS))
      .map((violation) => ({
        id: violation.id,
        impact: violation.impact,
        targets: violation.nodes.map((node) => node.target.join(" ")),
        help: violation.help,
      }));
    expect(unexpected).toEqual([]);
  });

  /**
   * The interactive primitives the original composite left outside the gate.
   * Each case owns its render so a violation names the primitive that caused
   * it, and each runs the same WCAG A/AA axe bar as the composite above.
   *
   * No case is skipped. Menu, Popover, Tree and Accordion render in place;
   * Switch and DatePicker are plain controls; MultiSelect's listbox is
   * portalled to <body>, so its axe target is document.body rather than the
   * render container (scanning the container alone would miss the listbox).
   * Placement maths depends on real layout and is not asserted here — this
   * gate covers the accessibility tree, not pixels.
   */
  type PrimitiveCase = {
    name: string;
    render: () => void | Promise<void>;
    assert: () => void;
  };

  const PRIMITIVE_CASES: readonly PrimitiveCase[] = [
    {
      name: "Menu",
      render: () => {
        render(() => (
          <Menu opened closeOnClickOutside={false} closeOnItemClick={false} onChange={() => undefined}>
            <Menu.Target>
              <Button>Bulk actions</Button>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Label>Paper positions</Menu.Label>
              <Menu.Item>Replay fills</Menu.Item>
              <Menu.Item disabled>Close selected</Menu.Item>
              <Menu.Divider />
              <Menu.Item>Save view</Menu.Item>
            </Menu.Dropdown>
          </Menu>
        ));
      },
      assert: () => {
        const trigger = screen.getByRole("button", { name: "Bulk actions" });
        expect(trigger).toHaveAttribute("aria-haspopup", "menu");
        expect(trigger).toHaveAttribute("aria-expanded", "true");
        expect(screen.getByRole("menu")).toBeInTheDocument();
        expect(screen.getAllByRole("menuitem")).toHaveLength(3);
        expect(screen.getByRole("menuitem", { name: "Close selected" })).toHaveAttribute("aria-disabled", "true");
        expect(screen.getByRole("separator")).toBeInTheDocument();
      },
    },
    {
      name: "Popover",
      render: () => {
        render(() => (
          <Popover opened onChange={() => undefined}>
            <PopoverTarget>
              <button type="button">Open settings</button>
            </PopoverTarget>
            <PopoverDropdown>
              <Button size="xs">Apply</Button>
            </PopoverDropdown>
          </Popover>
        ));
      },
      assert: () => {
        const trigger = screen.getByRole("button", { name: "Open settings" });
        expect(trigger).toHaveAttribute("aria-haspopup", "dialog");
        expect(trigger).toHaveAttribute("aria-expanded", "true");
        const dropdownId = trigger.getAttribute("aria-controls");
        expect(dropdownId).toBeTruthy();
        expect(document.getElementById(dropdownId!)).toContainElement(
          screen.getByRole("button", { name: "Apply" }),
        );
      },
    },
    {
      name: "MultiSelect",
      render: async () => {
        render(() => (
          <MultiSelect
            label="Sectors"
            data={[
              { value: "it", label: "IT" },
              { value: "banks", label: "Banks" },
            ]}
            value={["it"]}
            onChange={() => undefined}
            clearable
            description="Frozen sector list"
          />
        ));
        fireEvent.focus(screen.getByRole("combobox"));
        await screen.findByRole("listbox");
      },
      assert: () => {
        const combo = screen.getByRole("combobox", { name: "Sectors" });
        const listbox = screen.getByRole("listbox");
        expect(combo).toHaveAttribute("aria-expanded", "true");
        expect(combo).toHaveAttribute("aria-controls", listbox.id);
        const options = screen.getAllByRole("option");
        expect(options).toHaveLength(2);
        expect(options[0]).toHaveAttribute("aria-selected", "true");
        expect(options[1]).toHaveAttribute("aria-selected", "false");
        // Regression the widened gate caught: an option must be one widget,
        // never a wrapper around a second focusable control (nested-interactive).
        for (const option of options) {
          expect(option.querySelector("input, button, a[href], [tabindex]")).toBeNull();
        }
      },
    },
    {
      name: "Switch",
      render: () => {
        render(() => (
          <Switch label="Live quotes" description="Stream prices during market hours" defaultChecked />
        ));
      },
      assert: () => {
        const control = screen.getByRole("switch", { name: /Live quotes/ });
        expect(control).toBeChecked();
        const describedBy = control.getAttribute("aria-describedby");
        expect(describedBy).toBeTruthy();
        expect(document.getElementById(describedBy!)).toHaveTextContent("Stream prices during market hours");
      },
    },
    {
      name: "Tree",
      render: () => {
        render(() => (
          <Tree
            data={[
              {
                value: "a",
                label: "Alpha",
                children: [
                  { value: "a1", label: "Alpha One" },
                  { value: "a2", label: "Alpha Two", children: [{ value: "a21", label: "Alpha Two Deep" }] },
                ],
              },
              { value: "b", label: "Beta", disabled: true },
            ]}
            expanded={["a"]}
            {...({ "aria-label": "Universe tree" } as Record<string, unknown>)}
          />
        ));
      },
      assert: () => {
        expect(screen.getByRole("tree", { name: "Universe tree" })).toBeInTheDocument();
        expect(screen.getAllByRole("treeitem")).toHaveLength(4);
        expect(screen.getByRole("group")).toBeInTheDocument();
        const alpha = screen.getAllByRole("treeitem")[0];
        expect(alpha).toHaveAttribute("aria-expanded", "true");
        expect(alpha).toHaveAttribute("aria-level", "1");
        expect(screen.getByText("Beta").closest('[role="treeitem"]')).toHaveAttribute("aria-disabled", "true");
      },
    },
    {
      name: "Accordion",
      render: () => {
        render(() => (
          <Accordion defaultValue="filters">
            <Accordion.Item value="filters">
              <Accordion.Control>Filters</Accordion.Control>
              <Accordion.Panel>Applied filters</Accordion.Panel>
            </Accordion.Item>
            <Accordion.Item value="risk">
              <Accordion.Control>Risk controls</Accordion.Control>
              <Accordion.Panel>Limits</Accordion.Panel>
            </Accordion.Item>
          </Accordion>
        ));
      },
      assert: () => {
        const control = screen.getByRole("button", { name: "Filters" });
        expect(control).toHaveAttribute("aria-expanded", "true");
        const panel = screen.getByRole("region");
        expect(panel).toHaveTextContent("Applied filters");
        expect(panel).toHaveAttribute("aria-labelledby", control.id);
        expect(control).toHaveAttribute("aria-controls", panel.id);
      },
    },
    {
      name: "DatePicker",
      render: () => {
        render(() => (
          <DatePicker
            placeholder="Expiry date"
            value={new Date(2026, 3, 20)}
            onChange={() => undefined}
            clearable
            minDate={new Date(2026, 0, 1)}
            maxDate={new Date(2026, 11, 31)}
          />
        ));
      },
      assert: () => {
        const input = screen.getByLabelText("Expiry date");
        expect(input.tagName).toBe("INPUT");
        expect(input).toHaveAttribute("type", "date");
        expect(input).toHaveAttribute("min", "2026-01-01");
        expect(input).toHaveAttribute("max", "2026-12-31");
        expect(screen.getByRole("button", { name: "Clear date" })).toBeInTheDocument();
      },
    },
  ];

  describe("widened primitive matrix", () => {
    for (const primitive of PRIMITIVE_CASES) {
      test(`${primitive.name}: semantic contract and zero serious/critical axe violations`, async () => {
        await primitive.render();
        primitive.assert();

        // document.body, not the render container: MultiSelect portals its
        // listbox there, and a container-only scan would silently skip it.
        const result = await axe.run(document.body, {
          runOnly: { type: "tag", values: [...WCAG_TAGS] },
        });

        // Guard against a false green: axe must have executed rules here.
        const executedRules = [...result.passes, ...result.violations, ...result.incomplete];
        expect(executedRules.length).toBeGreaterThan(5);

        const unexpected = result.violations
          .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
          .filter((violation) => !(violation.id in KNOWN_BASELINE_EXCEPTIONS))
          .map((violation) => ({
            id: violation.id,
            impact: violation.impact,
            targets: violation.nodes.map((node) => node.target.join(" ")),
            help: violation.help,
          }));
        expect(unexpected).toEqual([]);
      });
    }
  });
});
