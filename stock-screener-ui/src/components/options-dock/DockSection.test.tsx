// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test } from "vitest";
import { cleanup, render, screen } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { DockSection } from "./DockSection";

afterEach(() => cleanup());

function renderSection() {
  return render(() => (
    <UIProvider>
      <DockSection
        title="LEGS"
        testId="section"
        headerTestId="section-header"
        meta={<span>meta</span>}
      >
        <span>body</span>
      </DockSection>
    </UIProvider>
  ));
}

describe("DockSection", () => {
  test("compact variant renders its caption", () => {
    render(() => (
      <UIProvider>
        <DockSection
          title="STRATEGY"
          titleCaption="preset"
          compact
          testId="compact-section"
          headerTestId="compact-header"
        >
          <span>control</span>
        </DockSection>
      </UIProvider>
    ));
    expect(screen.getByTestId("compact-header")).toHaveTextContent("preset");
    expect(screen.getByTestId("compact-section")).toHaveTextContent("control");
  });

  test("hideHeader drops the header band entirely (analytics band owns its strip)", () => {
    render(() => (
      <UIProvider>
        <DockSection title="PAYOFF" testId="band" headerTestId="band-header" hideHeader padded={false} fill>
          <span>chart</span>
        </DockSection>
      </UIProvider>
    ));
    expect(screen.queryByTestId("band-header")).toBeNull();
    expect(screen.getByTestId("band")).toHaveTextContent("chart");
  });

  test("the default variant does not leak a compact caption", () => {
    renderSection();
    expect(screen.getByTestId("section-header")).not.toHaveTextContent("preset");
  });
});
