// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { QUALITY_INFO } from "@/config/patternCatalog";
import { QualityBadge } from "./QualityBadge";


describe("QualityBadge", () => {
  afterEach(() => cleanup());

  test("renders the tier label", () => {
    render(() => <QualityBadge quality="textbook" />);
    expect(screen.getByTestId("patterns-quality-textbook")).toHaveTextContent("Textbook");
  });

  test("exposes the quality description as tooltip label", async () => {
    render(() => <QualityBadge quality="strong" />);
    fireEvent.mouseOver(screen.getByTestId("patterns-quality-strong"));
    expect(await screen.findByText(QUALITY_INFO.strong.description)).toBeInTheDocument();
  });

  test("prints — for an unknown tier instead of a fabricated label", () => {
    render(() => <QualityBadge quality="weird" />);
    expect(screen.getByTestId("patterns-quality-weird")).toHaveTextContent("—");
  });

  test.each([
    ["textbook", "Textbook"],
    ["strong", "Strong"],
    ["fair", "Fair"],
    ["marginal", "Marginal"],
  ] as Array<[string, string]>)("renders tier %s with label %s", (quality, label) => {
    render(() => <QualityBadge quality={quality} />);
    expect(screen.getByTestId(`patterns-quality-${quality}`)).toHaveTextContent(label);
  });

  test.each([["TEXTBOOK", "patterns-quality-textbook", "Textbook"]])(
    "matches tier case-insensitively: %s",
    (quality, testId, label) => {
      render(() => <QualityBadge quality={quality} />);
      expect(screen.getByTestId(testId)).toHaveTextContent(label);
    },
  );

  test.each([
    [null, "patterns-quality-unknown"],
    [undefined, "patterns-quality-unknown"],
    ["", "patterns-quality-unknown"],
  ] as Array<[null | undefined | string, string]>)(
    "prints — for missing quality %s",
    (quality, testId) => {
      render(() => <QualityBadge quality={quality} />);
      expect(screen.getByTestId(testId)).toHaveTextContent("—");
    },
  );

  test("supports a custom data-testid override", () => {
    render(() => <QualityBadge quality="strong" data-testid="custom-quality" />);
    expect(screen.getByTestId("custom-quality")).toHaveTextContent("Strong");
  });

  test("plain variant reproduces the card's inline quality text", () => {
    render(() => <QualityBadge quality="strong" variant="plain" />);
    const el = screen.getByTestId("patterns-quality-strong");
    expect(el).toHaveTextContent("Strong");
    expect(el.getAttribute("class") ?? "").toContain("cursor-help");
    expect(el.getAttribute("class") ?? "").toContain("shrink-0");
  });

  test("plain variant prints — for missing quality, still tooltip-wrapped", () => {
    render(() => <QualityBadge quality={null} variant="plain" />);
    expect(screen.getByTestId("patterns-quality-unknown")).toHaveTextContent("—");
  });
});
