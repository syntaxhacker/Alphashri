// @vitest-environment happy-dom
import { render, screen, cleanup } from "@solidjs/testing-library";
import { afterEach, describe, expect, test } from "vitest";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { CollapsiblePanel, panelScrollCueVisible } from "./CollapsiblePanel";

afterEach(cleanup);

describe("panelScrollCueVisible (R13 predicate)", () => {
  test("shows only when overflowing and not at bottom", () => {
    expect(panelScrollCueVisible(true, false)).toBe(true);
    expect(panelScrollCueVisible(true, true)).toBe(false);
    expect(panelScrollCueVisible(false, false)).toBe(false);
    expect(panelScrollCueVisible(false, true)).toBe(false);
  });
});

describe("CollapsiblePanel scroll cue (R13)", () => {
  test("renders no cue when the body fits (jsdom has no overflow)", () => {
    render(() => (
      <UIProvider>
        <CollapsiblePanel id="config" title="Config" open onToggle={() => {}}>
          <div>content</div>
        </CollapsiblePanel>
      </UIProvider>
    ));
    expect(screen.getByTestId("panel-body-config")).toBeInTheDocument();
    expect(screen.queryByTestId("panel-scroll-cue-config")).not.toBeInTheDocument();
  });
});
