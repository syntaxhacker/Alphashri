// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { createSignal } from "solid-js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import {
  DEFAULT_RISK_REWARD,
  RiskRewardControl,
  normalizeRiskReward,
  riskRewardRatio,
  type RiskRewardMode,
} from "./RiskRewardControl";
import "@testing-library/jest-dom/vitest";

afterEach(() => cleanup());

function Wrapper(props: { children: JSX.Element }) {
  return <UIProvider>{props.children}</UIProvider>;
}

describe("RiskRewardControl", () => {
  it("exposes 1:1, 1:2 and Custom as an ARIA radio group with 1:2 default", () => {
    render(() => <RiskRewardControl value={DEFAULT_RISK_REWARD} onChange={vi.fn()} />, {
      wrapper: Wrapper,
    });
    const group = screen.getByTestId("risk-reward-control");
    expect(group).toHaveAttribute("role", "radiogroup");
    expect(group).toHaveAttribute("aria-label", "Risk reward");
    expect(screen.getByTestId("risk-reward-preset-1-1")).toHaveAttribute("aria-checked", "false");
    expect(screen.getByTestId("risk-reward-preset-1-2")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("risk-reward-preset-custom")).toHaveAttribute("aria-checked", "false");
    expect(riskRewardRatio("1:1")).toBe(1);
    expect(riskRewardRatio("1:2")).toBe(2);
    expect(riskRewardRatio("custom")).toBeNull();
  });

  it("emits the chosen mode on click and tracks controlled value", async () => {
    const onChange = vi.fn();
    const [mode, setMode] = createSignal<RiskRewardMode>(DEFAULT_RISK_REWARD);
    render(
      () => (
        <RiskRewardControl
          value={mode()}
          onChange={(next) => {
            setMode(next);
            onChange(next);
          }}
        />
      ),
      { wrapper: Wrapper },
    );
    fireEvent.click(screen.getByTestId("risk-reward-preset-1-1"));
    expect(onChange).toHaveBeenCalledWith("1:1");
    expect(screen.getByTestId("risk-reward-preset-1-1")).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByTestId("risk-reward-preset-custom"));
    expect(onChange).toHaveBeenCalledWith("custom");
    expect(screen.getByTestId("risk-reward-preset-custom")).toHaveAttribute("aria-checked", "true");
  });

  it("keeps one roving tab stop and moves selection with arrow keys", async () => {
    const onChange = vi.fn();
    const [mode, setMode] = createSignal<RiskRewardMode>("1:2");
    render(
      () => (
        <RiskRewardControl
          value={mode()}
          onChange={(next) => {
            setMode(next);
            onChange(next);
          }}
        />
      ),
      { wrapper: Wrapper },
    );
    const oneToOne = screen.getByTestId("risk-reward-preset-1-1");
    const oneToTwo = screen.getByTestId("risk-reward-preset-1-2");
    const custom = screen.getByTestId("risk-reward-preset-custom");
    await waitFor(() => {
      expect(oneToTwo.tabIndex).toBe(0);
      expect(oneToOne.tabIndex).toBe(-1);
    });
    oneToTwo.focus();
    fireEvent.keyDown(oneToTwo, { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledWith("custom");
    expect(document.activeElement).toBe(custom);
    fireEvent.keyDown(custom, { key: "ArrowRight" });
    expect(onChange).toHaveBeenCalledWith("1:1");
    expect(document.activeElement).toBe(oneToOne);
  });

  it("is inert with no tab stops while running", async () => {
    render(() => <RiskRewardControl value="1:2" onChange={vi.fn()} disabled />, { wrapper: Wrapper });
    const group = screen.getByTestId("risk-reward-control");
    expect(group).toHaveAttribute("aria-disabled", "true");
    expect(group).toHaveAttribute("inert");
    await waitFor(() => {
      expect(screen.getByTestId("risk-reward-preset-1-2").tabIndex).toBe(-1);
    });
  });

  it("normalizes preset tokens, Custom and absent/numeric values", () => {
    expect(normalizeRiskReward(undefined)).toBe("1:2");
    expect(normalizeRiskReward("1:1")).toBe("1:1");
    expect(normalizeRiskReward(1)).toBe("1:1");
    expect(normalizeRiskReward("1:2")).toBe("1:2");
    expect(normalizeRiskReward(2)).toBe("1:2");
    expect(normalizeRiskReward("custom")).toBe("custom");
    expect(normalizeRiskReward(1.5)).toBe("1:2");
  });
});
