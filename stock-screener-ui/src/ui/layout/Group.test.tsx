// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { Group } from "./Group";

describe("Group", () => {
  test("does not paint layout-only props onto the element", () => {
    render(() => (
      <Group data-testid="group" grow preventGrowOverflow role="group" aria-label="Toolbar" />
    ));

    const group = screen.getByTestId("group");
    expect(group).toHaveAttribute("role", "group");
    expect(group).toHaveAttribute("aria-label", "Toolbar");
    expect(group).not.toHaveAttribute("grow");
    expect(group).not.toHaveAttribute("preventGrowOverflow");
    expect(group).not.toHaveAttribute("spacing");
  });

  test("component selects a semantic element and forwards identity, style and clicks", () => {
    const onClick = vi.fn();
    render(() => (
      <Group
        component="nav"
        data-testid="group"
        className="my-group"
        style={{ "margin-top": "6px" }}
        onClick={onClick}
      >
        nav item
      </Group>
    ));

    const group = screen.getByTestId("group");
    expect(group.tagName).toBe("NAV");
    expect(group).toHaveClass("my-group");
    expect(group.style.marginTop).toBe("6px");
    expect(group).toHaveTextContent("nav item");
    fireEvent.click(group);
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
