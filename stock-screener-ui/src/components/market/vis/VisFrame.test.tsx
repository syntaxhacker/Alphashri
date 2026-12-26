// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test } from "vitest";
import { VisEmpty } from "./VisFrame";

afterEach(cleanup);

describe("VisEmpty", () => {
  test("uses a span by default", () => {
    render(() => <VisEmpty message="No data" testId="empty-default" />);
    const empty = screen.getByTestId("empty-default");
    expect(empty.firstElementChild?.tagName).toBe("SPAN");
    expect(empty).toHaveTextContent("No data");
  });

  test("can preserve a paragraph text root", () => {
    render(() => <VisEmpty message="No data" testId="empty-paragraph" span={false} />);
    const empty = screen.getByTestId("empty-paragraph");
    expect(empty.firstElementChild?.tagName).toBe("P");
    expect(empty).toHaveTextContent("No data");
  });
});
