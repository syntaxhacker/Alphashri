// @vitest-environment happy-dom
import { createSignal } from "solid-js";
import { fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { describe, expect, test, vi } from "vitest";
import { Modal } from "./Modal";
import { Tooltip } from "./Tooltip";
import * as palette from "../palette";

type TipProps = Parameters<typeof Tooltip>[0];

function setup(overrides: Partial<TipProps> = {}) {
  const onFocus = vi.fn();
  const onBlur = vi.fn();
  const onMouseEnter = vi.fn();
  const onMouseLeave = vi.fn();

  render(() => (
    <Tooltip
      label="Helpful hint"
      data-testid="tip"
      onFocus={onFocus}
      onBlur={onBlur}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      {...overrides}
    >
      <button type="button">Trigger</button>
    </Tooltip>
  ));

  return {
    wrapper: () => screen.getByTestId("tip-wrapper") as HTMLElement,
    trigger: () => screen.getByRole("button", { name: "Trigger" }) as HTMLElement,
    tooltip: () => screen.queryByRole("tooltip") as HTMLElement | null,
    onFocus,
    onBlur,
    onMouseEnter,
    onMouseLeave,
  };
}

/** A non-focusable trigger: the case the opt-in tab stop exists for. */
function setupPlain(overrides: Partial<TipProps> = {}) {
  const onFocus = vi.fn();
  const onBlur = vi.fn();
  const onClick = vi.fn();

  render(() => (
    <Tooltip
      label="Helpful hint"
      data-testid="plain"
      focusable
      onFocus={onFocus}
      onBlur={onBlur}
      onClick={onClick}
      {...overrides}
    >
      <span>Plain trigger</span>
    </Tooltip>
  ));

  return {
    wrapper: () => screen.getByTestId("plain-wrapper") as HTMLElement,
    tooltip: () => screen.queryByRole("tooltip") as HTMLElement | null,
    onFocus,
    onBlur,
    onClick,
  };
}

describe("Tooltip public props", () => {
  test("withinPortal is not part of the public surface", () => {
    const props: TipProps = { label: "Helpful hint" };
    // @ts-expect-error withinPortal was removed; the tooltip is always portalled
    expect(props.withinPortal).toBeUndefined();
  });
});

describe("Tooltip a11y contracts", () => {
  test("opens on keyboard focus of the trigger", async () => {
    const { trigger, tooltip, onFocus } = setup();
    expect(tooltip()).toBeNull();

    trigger().focus();

    await waitFor(() => expect(tooltip()).toBeInTheDocument());
    expect(tooltip()).toHaveTextContent("Helpful hint");
    expect(onFocus).toHaveBeenCalledTimes(1);
  });

  test("closes on blur of the trigger", async () => {
    const { trigger, tooltip, onBlur } = setup();
    trigger().focus();
    await waitFor(() => expect(tooltip()).toBeInTheDocument());

    trigger().blur();

    await waitFor(() => expect(tooltip()).toBeNull());
    expect(onBlur).toHaveBeenCalledTimes(1);
  });

  test("portalled tooltip has role and id; wrapper references it only while open", async () => {
    const { wrapper, trigger, tooltip } = setup();
    expect(wrapper()).not.toHaveAttribute("aria-describedby");

    trigger().focus();
    await waitFor(() => expect(tooltip()).toBeInTheDocument());

    const tip = screen.getByRole("tooltip") as HTMLElement;
    expect(tip).toHaveAttribute("role", "tooltip");
    expect(tip.id).toBeTruthy();
    expect(wrapper()).toHaveAttribute("aria-describedby", tip.id);
    expect(document.getElementById(tip.id)).toBe(tip);

    trigger().blur();
    await waitFor(() => expect(tooltip()).toBeNull());

    expect(wrapper()).not.toHaveAttribute("aria-describedby");
    expect(document.getElementById(tip.id)).toBeNull();
  });

  test("Escape hides the tooltip immediately and clears the description", async () => {
    const { wrapper, trigger, tooltip } = setup({ closeDelay: 1000 });
    trigger().focus();
    await waitFor(() => expect(tooltip()).toBeInTheDocument());
    expect(wrapper()).toHaveAttribute("aria-describedby", tooltip()!.id);

    fireEvent.keyDown(trigger(), { key: "Escape" });

    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(wrapper()).not.toHaveAttribute("aria-describedby");
  });

  test("hover still opens and closes, honouring open/close delays", async () => {
    const { wrapper, tooltip, onMouseEnter, onMouseLeave } = setup({
      openDelay: 40,
      closeDelay: 40,
    });

    fireEvent.mouseEnter(wrapper());
    expect(onMouseEnter).toHaveBeenCalledTimes(1);
    expect(tooltip()).toBeNull();
    await waitFor(() => expect(tooltip()).toBeInTheDocument());

    fireEvent.mouseLeave(wrapper());
    expect(onMouseLeave).toHaveBeenCalledTimes(1);
    expect(tooltip()).toBeInTheDocument();
    await waitFor(() => expect(tooltip()).toBeNull());
  });

  test("disabled renders only the child and never opens", async () => {
    const { trigger } = setup({ disabled: true });

    expect(screen.queryByTestId("tip-wrapper")).toBeNull();
    expect(trigger()).toBeInTheDocument();
    expect(trigger()).not.toHaveAttribute("aria-describedby");

    trigger().focus();
    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());
  });

  test("names the wrapper through a valid role instead of a role-less span", () => {
    const { wrapper } = setup();
    // axe: aria-prohibited-attr. A generic <span> cannot own an aria-label;
    // the label survives only on a role that permits author naming.
    expect(wrapper()).toHaveAttribute("role", "group");
    expect(wrapper()).toHaveAttribute("aria-label", "Helpful hint");
    expect(screen.getByRole("button", { name: "Trigger" })).toBeInTheDocument();
  });

  test("does not duplicate an aria-label already on the child", () => {
    render(() => (
      <Tooltip label="Helpful hint" data-testid="named">
        <button type="button" aria-label="Custom name">Trigger</button>
      </Tooltip>
    ));

    const wrapper = screen.getByTestId("named-wrapper");
    expect(wrapper).not.toHaveAttribute("aria-label");
    expect(wrapper).not.toHaveAttribute("role");
    expect(screen.getByRole("button", { name: "Custom name" })).toBeInTheDocument();
  });

  test("never leaves aria-label on a role-less span", () => {
    const named = setup();
    expect(named.wrapper().hasAttribute("aria-label")).toBe(true);
    expect(named.wrapper().getAttribute("role")).not.toBeNull();

    render(() => (
      <Tooltip label="Helpful hint" data-testid="plain-name">
        <button type="button" aria-label="Custom name">Trigger</button>
      </Tooltip>
    ));
    const plain = screen.getByTestId("plain-name-wrapper");
    expect(plain.tagName).toBe("SPAN");
    expect(plain).not.toHaveAttribute("aria-label");
    expect(plain).not.toHaveAttribute("role");
  });

  test("does not duplicate an aria-labelledby already on the child", () => {
    render(() => (
      <>
        <span id="external-name">Custom name</span>
        <Tooltip label="Helpful hint" data-testid="labelled">
          <button type="button" aria-labelledby="external-name">Trigger</button>
        </Tooltip>
      </>
    ));

    expect(screen.getByTestId("labelled-wrapper")).not.toHaveAttribute("aria-label");
    expect(screen.getByRole("button", { name: "Custom name" })).toBeInTheDocument();
  });

  test("preserves a caller-supplied aria-describedby while adding the tooltip id", async () => {
    const { wrapper, trigger, tooltip } = setup({ "aria-describedby": "external-note" });
    expect(wrapper()).toHaveAttribute("aria-describedby", "external-note");

    trigger().focus();
    await waitFor(() => expect(tooltip()).toBeInTheDocument());

    expect(wrapper()).toHaveAttribute(
      "aria-describedby",
      `external-note ${screen.getByRole("tooltip").id}`,
    );
  });
});

describe("Tooltip opt-in tab stop", () => {
  test("does not add a tab stop by default", () => {
    const { wrapper, trigger } = setup();

    expect(wrapper()).not.toHaveAttribute("tabindex");
    // Only the real button is in the tab order — no duplicate stop around it.
    expect(screen.getAllByRole("button")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "Trigger" })).toBe(trigger());
  });

  test("opts the wrapper into the tab sequence for non-focusable content", () => {
    const { wrapper } = setupPlain();

    expect(wrapper()).toHaveAttribute("tabindex", "0");
    expect(wrapper()).toHaveAttribute("role", "group");
  });

  test("never exposes a false button role on a focusable wrapper", () => {
    const { wrapper } = setupPlain();

    expect(screen.queryByRole("button", { name: "Helpful hint" })).toBeNull();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
    expect(wrapper().getAttribute("role")).toBe("group");
  });

  test("names the focusable wrapper and gives it a visible focus ring", () => {
    const { wrapper } = setupPlain();

    expect(wrapper()).toHaveAttribute("role", "group");
    expect(wrapper()).toHaveAttribute("aria-label", "Helpful hint");
    expect(wrapper().className).toContain("focus-visible:ring-2");
    expect(wrapper().className).toContain("focus-visible:ring-[var(--color-fin-state-focus)]");
    expect(wrapper().className).toContain("focus-visible:ring-offset-2");
    // A plain wrapper must not borrow the focus styling without the tab stop.
    expect(setup().wrapper().className).not.toContain("focus-visible:ring-");
  });

  test("opens on focus of the wrapper and closes on its blur", async () => {
    const { wrapper, tooltip, onFocus, onBlur } = setupPlain();
    expect(tooltip()).toBeNull();

    wrapper().focus();

    await waitFor(() => expect(tooltip()).toBeInTheDocument());
    expect(tooltip()).toHaveTextContent("Helpful hint");
    expect(onFocus).toHaveBeenCalledTimes(1);
    expect(wrapper()).toHaveAttribute("aria-describedby", screen.getByRole("tooltip").id);

    wrapper().blur();

    await waitFor(() => expect(tooltip()).toBeNull());
    expect(onBlur).toHaveBeenCalledTimes(1);
    expect(wrapper()).not.toHaveAttribute("aria-describedby");
  });

  test("Enter/Space do not synthesise activation; existing callbacks still work", async () => {
    const { wrapper, tooltip, onClick } = setupPlain();
    wrapper().focus();
    await waitFor(() => expect(tooltip()).toBeInTheDocument());

    fireEvent.keyDown(wrapper(), { key: "Enter" });
    fireEvent.keyDown(wrapper(), { key: " " });

    expect(onClick).not.toHaveBeenCalled();
    expect(tooltip()).toBeInTheDocument();

    // The caller's own callback is untouched — a real click still fires it.
    fireEvent.click(wrapper());
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

describe("Tooltip surface and motion tokens", () => {
  test("the floating box uses the raised surface, the popover elevation and the control radius", async () => {
    const { trigger, tooltip } = setup();
    trigger().focus();
    await waitFor(() => expect(tooltip()).toBeInTheDocument());

    const tip = tooltip()!;
    expect(tip.className).toContain("bg-fin-surface-alt");
    expect(tip.className).toContain("rounded-md");
    expect(tip.className).not.toContain("shadow-md");
    expect(tip.className).not.toContain("rounded-sm");
    expect(tip.style.boxShadow).toBe(palette.ELEVATION_POPOVER);
  });

  test("motion tokens drive the fade and reduced motion removes it", async () => {
    const { trigger, tooltip } = setup();
    trigger().focus();
    await waitFor(() => expect(tooltip()).toBeInTheDocument());

    const tip = tooltip()!;
    expect(tip.className).toContain("motion-reduce:transition-none");
    expect(tip.className).toContain("duration-[var(--motion-duration-fast)]");
    expect(tip.className).toContain("ease-[var(--motion-easing-standard)]");
  });

  test("the optional arrow is decorative and points back at the trigger", async () => {
    const { trigger, tooltip } = setup({ withArrow: true });
    trigger().focus();
    await waitFor(() => expect(tooltip()).toBeInTheDocument());

    const arrow = tooltip()!.querySelector('[aria-hidden="true"]') as HTMLElement;
    expect(arrow).not.toBeNull();
    // The arrow sits on the edge facing the trigger and points back at it: when
    // it is pinned above (top), it is drawn by the bottom border, and vice versa.
    if (arrow.style.top) {
      expect(arrow.style.borderBottomColor).toBeTruthy();
      expect(arrow.style.borderTopColor).toBeFalsy();
    } else {
      expect(arrow.style.borderTopColor).toBeTruthy();
      expect(arrow.style.borderBottomColor).toBeFalsy();
    }
  });
});

function rect(top: number, left: number, width: number, height: number): DOMRect {
  return {
    top,
    left,
    width,
    height,
    bottom: top + height,
    right: left + width,
    x: left,
    y: top,
    toJSON: () => ({}),
  } as DOMRect;
}

describe("Tooltip placement and dismissal", () => {
  test("flips to the opposite slot when the requested one would cover another control", async () => {
    render(() => (
      <>
        <button type="button" data-testid="scan-again">Scan again</button>
        <Tooltip label="Filters hint" position="top" data-testid="tip">
          <button type="button">Filters</button>
        </Tooltip>
      </>
    ));
    const wrapper = screen.getByTestId("tip-wrapper");
    const trigger = screen.getByRole("button", { name: "Filters" });
    trigger.focus();
    await waitFor(() => expect(screen.getByRole("tooltip")).toBeInTheDocument());

    const tip = screen.getByRole("tooltip");
    const scan = screen.getByTestId("scan-again");
    vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue(rect(100, 100, 80, 20));
    vi.spyOn(tip, "getBoundingClientRect").mockReturnValue(rect(0, 0, 200, 40));
    vi.spyOn(scan, "getBoundingClientRect").mockReturnValue(rect(50, 80, 180, 30));

    // The requested top slot (y 54–94) overlaps Scan again (y 50–80).
    window.dispatchEvent(new Event("resize"));

    await waitFor(() => {
      // Flipped below the trigger: 100 + 20 + 6.
      expect(Number.parseFloat(tip.style.top)).toBe(126);
    });
  });

  test("stacks above app chrome instead of under a toolbar", async () => {
    const { trigger, tooltip } = setup();
    trigger().focus();
    await waitFor(() => expect(tooltip()).toBeInTheDocument());

    const z = tooltip()!.className.match(/\bz-\[(\d+)\]/);
    expect(z).not.toBeNull();
    expect(Number(z![1])).toBeGreaterThan(1400);
  });

  test("pointerdown outside closes immediately instead of waiting out closeDelay", async () => {
    const { trigger, tooltip } = setup({ closeDelay: 1000 });
    trigger().focus();
    await waitFor(() => expect(tooltip()).toBeInTheDocument());

    fireEvent.pointerDown(document.body);

    expect(tooltip()).toBeNull();
  });

  test("a modal opening closes an open tooltip", async () => {
    const [opened, setOpened] = createSignal(false);
    render(() => (
      <>
        <Tooltip label="Helpful hint" data-testid="tip" closeDelay={1000}>
          <button type="button">Trigger</button>
        </Tooltip>
        <Modal opened={opened()} onClose={() => setOpened(false)} title="Filters">
          <button type="button">Apply</button>
        </Modal>
      </>
    ));
    screen.getByRole("button", { name: "Trigger" }).focus();
    await waitFor(() => expect(screen.getByRole("tooltip")).toBeInTheDocument());

    setOpened(true);

    await waitFor(() => expect(screen.queryByRole("tooltip")).toBeNull());

    // Closing restores focus to the trigger; that restore must not resurrect
    // the tooltip the modal just dismissed.
    setOpened(false);
    await waitFor(() => expect(screen.queryByRole("button", { name: "Apply" })).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
