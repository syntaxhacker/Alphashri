// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test } from "vitest";
import { screen } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { SectionHeader } from "./SectionHeader";

const railLike = (header: HTMLElement) =>
  Array.from(header.querySelectorAll<HTMLElement>("*")).filter(
    (el) =>
      el.className.includes("bg-fin-") ||
      (el.style.width === "4px" && el.style.height === "18px"),
  );

describe("SectionHeader", () => {
  test("renders a readable title and no accent rail", () => {
    renderWithProviders(() => <SectionHeader title="Open positions" data-testid="header" />);

    const header = screen.getByTestId("header");
    const title = screen.getByText("Open positions");
    expect(header).toContainElement(title);
    expect(title.tagName).toBe("P");
    expect(header.textContent).toBe("Open positions");
    expect(header.firstElementChild).toBe(title);
    expect(railLike(header)).toHaveLength(0);
  });

  test("omits the badge for null/undefined but shows zero and string badges", () => {
    renderWithProviders(() => <SectionHeader title="No badge" data-testid="without" />);
    renderWithProviders(() => <SectionHeader title="Zero" badge={0} data-testid="zero" />);
    renderWithProviders(() => <SectionHeader title="Trades" badge="12" data-testid="string" />);

    const without = screen.getByTestId("without");
    expect(without.children).toHaveLength(1);
    expect(without).toHaveTextContent("No badge");
    expect(without.querySelector("span")).toBeNull();

    const zero = screen.getByTestId("zero");
    expect(zero.children).toHaveLength(2);
    expect(zero).toHaveTextContent("0");
    expect((zero.children[1] as HTMLElement).style.backgroundColor).toBe(
      "var(--ui-badge-primary-wash)",
    );
    expect(railLike(zero)).toHaveLength(0);

    const stringHeader = screen.getByTestId("string");
    expect(stringHeader.children).toHaveLength(2);
    expect(stringHeader).toHaveTextContent("12");
    expect((stringHeader.children[1] as HTMLElement).style.backgroundColor).toBe(
      "var(--ui-badge-primary-wash)",
    );
    expect(railLike(stringHeader)).toHaveLength(0);
  });

  test("uses semantic badge tone tokens, not colour names or a NULL fallback label", () => {
    const cases: Array<[string, string]> = [
      ["primary", "var(--ui-badge-primary-wash)"],
      ["success", "var(--ui-badge-positive-wash)"],
      ["error", "var(--ui-badge-negative-wash)"],
      ["warning", "var(--ui-badge-warning-wash)"],
      ["info", "var(--ui-badge-info-wash)"],
      ["secondary", "var(--ui-badge-muted-wash)"],
      ["not-a-colour", "var(--ui-badge-primary-wash)"],
    ];
    for (const [color, expected] of cases) {
      renderWithProviders(() =>
        <SectionHeader title="Breadth" badge="12" color={color} data-testid={`tone-${color}`} />,
      );
      const header = screen.getByTestId(`tone-${color}`);
      expect(header.children, color).toHaveLength(2);
      expect(header.firstElementChild?.tagName, color).toBe("P");
      expect((header.children[1] as HTMLElement).style.backgroundColor, color).toBe(expected);
      expect(header.textContent, color).toBe("Breadth12");
      expect(railLike(header), color).toHaveLength(0);
    }
  });

  test("accepts the historical dataTestid spelling and prefers the canonical prop", () => {
    renderWithProviders(() => <SectionHeader title="Legacy" dataTestid="legacy-id" />);
    expect(screen.getByTestId("legacy-id")).toHaveTextContent("Legacy");

    renderWithProviders(() =>
      <SectionHeader title="Both" dataTestid="legacy-loses" data-testid="canonical-wins" />,
    );
    expect(screen.getByTestId("canonical-wins")).toHaveTextContent("Both");
    expect(screen.queryByTestId("legacy-loses")).not.toBeInTheDocument();
  });
});
