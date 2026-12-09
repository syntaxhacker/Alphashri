// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { OPTIONS_VIEWS, WorkspaceViewTabs } from "./WorkspaceViewTabs";

afterEach(cleanup);

describe("WorkspaceViewTabs", () => {
  it("renders only the four terse view labels", () => {
    renderWithProviders(() => <WorkspaceViewTabs value="build" onChange={vi.fn()} />);

    for (const [id, label] of [
      ["options-view-tab-build", "Build"],
      ["options-view-tab-positions", "Positions"],
      ["options-view-tab-replay", "Options replay"],
      ["options-view-tab-analytics", "Analytics"],
    ] as const) {
      expect(screen.getByTestId(id)).toHaveTextContent(label);
    }
    expect(OPTIONS_VIEWS).toEqual(["build", "positions", "replay", "analytics"]);
  });

  it("calls onChange with the selected view", () => {
    const onChange = vi.fn();
    renderWithProviders(() => <WorkspaceViewTabs value="build" onChange={onChange} />);

    fireEvent.click(screen.getByTestId("options-view-tab-replay"));
    expect(onChange).toHaveBeenCalledWith("replay");
  });
});
