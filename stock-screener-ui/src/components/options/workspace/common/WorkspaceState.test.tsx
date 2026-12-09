// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { WorkspaceState } from "./WorkspaceState";

afterEach(cleanup);

describe("WorkspaceState", () => {
  it.each([
    ["loading", "Loading"],
    ["error", "Failed to load"],
    ["empty", "No data"],
  ] as const)("shows a one-line %s state without a dead action", (kind, message) => {
    renderWithProviders(() => <WorkspaceState kind={kind} />);

    expect(screen.getByTestId(`workspace-state-${kind}`)).toHaveTextContent(message);
    expect(screen.queryByTestId("workspace-state-action")).not.toBeInTheDocument();
  });

  it("announces errors as alerts and never truncates the message without an escape", () => {
    const message = "Chain upstream unavailable — the November expiry snapshot could not be loaded from the provider";
    renderWithProviders(() => <WorkspaceState kind="error" message={message} />);

    const box = screen.getByTestId("workspace-state-error");
    expect(box).toHaveAttribute("role", "alert");
    const text = screen.getByText(message);
    expect(text).toHaveAttribute("title", message);
    expect(text.className).not.toContain("truncate");
  });

  it("uses a custom message and wires the single action", () => {
    const onAction = vi.fn();
    renderWithProviders(() => (
      <WorkspaceState kind="empty" message="No legs" actionLabel="Add leg" onAction={onAction} />
    ));

    expect(screen.getByTestId("workspace-state-empty")).toHaveTextContent("No legs");
    fireEvent.click(screen.getByTestId("workspace-state-action"));
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});
