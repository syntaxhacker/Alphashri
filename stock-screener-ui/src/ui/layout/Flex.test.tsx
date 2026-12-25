// @vitest-environment happy-dom
import { describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen } from "@solidjs/testing-library";
import { Flex } from "./Flex";

describe("Flex", () => {
  test("component selects a semantic element and forwards identity, style and events", () => {
    const onMouseEnter = vi.fn();
    render(() => (
      <Flex
        component="ul"
        data-testid="list"
        className="my-flex"
        style={{ "background-color": "red" }}
        role="list"
        onMouseEnter={onMouseEnter}
      >
        <li>item</li>
      </Flex>
    ));

    const list = screen.getByTestId("list");
    expect(list.tagName).toBe("UL");
    expect(list).toHaveClass("my-flex");
    expect(list).toHaveStyle("background-color: red");
    expect(list).toHaveAttribute("role", "list");
    expect(list.querySelector("li")).toHaveTextContent("item");
    fireEvent.mouseEnter(list);
    expect(onMouseEnter).toHaveBeenCalledTimes(1);
  });
});
