// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import * as palette from "@/ui/palette";
import "@testing-library/jest-dom/vitest";
import { PatternStrategyConfigPanel } from "./PatternStrategyConfigPanel";
import { __resetPatternStrategiesStoreForTests } from "../../state/patternStrategies";
import { getUserConfig } from "../../api/userConfigs";
import type { SavedPatternStrategy } from "../../types/patternStrategy";

vi.mock("../../api/userConfigs", () => ({
  getUserConfig: vi.fn(),
  putUserConfig: vi.fn(),
}));

const mGet = vi.mocked(getUserConfig);

function Wrapper(props: { children: JSX.Element }) {
  return <UIProvider>{props.children}</UIProvider>;
}

function savedCombo(over: Partial<SavedPatternStrategy> = {}): SavedPatternStrategy {
  return {
    id: "combo-1",
    name: "Bear Flag Day Short",
    description: "",
    match_mode: "any",
    patterns: [{ pattern_id: "bear_flag", status: "any", min_confidence: 0 }],
    trade_plan: {
      side: "short",
      holding_bars: 1,
      stop_loss_pct: 0,
      take_profit_pct: 0,
      trade_size: 100,
    },
    ...over,
  };
}

function mockPersistence(initial: SavedPatternStrategy[] = []) {
  mGet.mockResolvedValue({
    scope: "backtest.pattern_strategies",
    version: 1,
    saved: initial.length > 0,
    updated_at: "2026-12-18T00:00:00+00:00",
    config: { v: 1, strategies: initial },
  });
}

function params(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    pattern_id: "bear_flag",
    pattern_rules: JSON.stringify([
      { pattern_id: "bear_flag", status: "any", min_confidence: 0 },
    ]),
    match_mode: "any",
    signal_status: "any",
    side: "short",
    holding_bars: 1,
    stop_loss_pct: 0,
    take_profit_pct: 0,
    trade_size: 100,
    ...over,
  };
}

function renderPanel(over: Record<string, unknown> = {}) {
  const onApply = vi.fn();
  const onRun = vi.fn();
  const rendered = render(
    () => (
      <PatternStrategyConfigPanel
        params={params(over)}
        onApplyPatternStrategy={onApply}
        onRun={onRun}
      />
    ),
    { wrapper: Wrapper },
  );
  return { onApply, onRun, ...rendered };
}

const presetSelect = () =>
  screen.getByTestId("pattern-strategy-preset-select").querySelector("select") as HTMLSelectElement;

const optionLabels = (select: HTMLSelectElement) =>
  [...select.options].filter((option) => option.value !== "").map((option) => option.textContent?.trim());

beforeEach(() => {
  vi.clearAllMocks();
  __resetPatternStrategiesStoreForTests();
  mockPersistence();
});

afterEach(cleanup);

describe("PatternStrategyConfigPanel", () => {
  it("matches a saved strategy by id and prefers its library name over the params name", async () => {
    mockPersistence([savedCombo({ id: "combo-1", name: "Saved Library Name" })]);
    renderPanel({
      pattern_strategy_id: "combo-1",
      pattern_strategy_name: "Params Name",
    });

    const card = () => screen.getByTestId("pattern-strategy-current-card");
    await waitFor(() =>
      expect(within(card()).getByText("Saved Library Name")).toBeInTheDocument(),
    );
    expect(within(card()).queryByText("Params Name")).not.toBeInTheDocument();
    expect(presetSelect().value).toBe("combo-1");
  });

  it("falls back to __current__ with the no-pattern label when the id is not saved", async () => {
    mockPersistence([savedCombo({ id: "combo-1", name: "Saved One" })]);
    renderPanel({
      pattern_rules: "[]",
      pattern_id: "",
      side: "auto",
      pattern_strategy_id: "missing-id",
      pattern_strategy_name: "",
    });

    await waitFor(() => expect(optionLabels(presetSelect())).toContain("Saved One"));
    expect(presetSelect().value).toBe("__current__");
    expect(optionLabels(presetSelect())).toEqual(["Current combo (no patterns)", "Saved One"]);
    expect(screen.getByTestId("pattern-strategy-current-card")).toHaveTextContent(
      "No patterns selected",
    );
    expect(screen.getByTestId("pattern-strategy-current-card")).toHaveTextContent("Choose a side");
  });

  it("labels an unsaved combo with patterns as Current custom combo", async () => {
    mockPersistence([savedCombo({ id: "combo-1", name: "Saved One" })]);
    renderPanel();
    await waitFor(() => expect(optionLabels(presetSelect())).toContain("Saved One"));
    expect(presetSelect().value).toBe("__current__");
    expect(optionLabels(presetSelect())).toEqual(["Current custom combo", "Saved One"]);
  });

  it("prefers the params name when no saved strategy matches", async () => {
    renderPanel({ pattern_strategy_id: "missing-id", pattern_strategy_name: "Params Name" });
    expect(await screen.findByText("Params Name")).toBeInTheDocument();
    expect(presetSelect().value).toBe("__current__");
  });

  it("falls back to Custom pattern combo when neither a saved nor a params name exists", async () => {
    renderPanel({ pattern_id: "bear_flag" });
    expect(await screen.findByText("Custom pattern combo")).toBeInTheDocument();
  });

  it("applies a saved preset through onApplyPatternStrategy", async () => {
    mockPersistence([savedCombo({ id: "combo-2", name: "Preset Two" })]);
    const { onApply } = renderPanel();

    await waitFor(() => expect(optionLabels(presetSelect())).toContain("Preset Two"));
    await fireEvent.input(presetSelect(), { target: { value: "combo-2" } });

    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0]![0]).toMatchObject({ id: "combo-2", name: "Preset Two" });
  });

  it("opens the builder when the current combo option is chosen", async () => {
    renderPanel();
    await fireEvent.input(presetSelect(), { target: { value: "__current__" } });
    expect(await screen.findByTestId("pattern-strategy-builder")).toBeInTheDocument();
  });

  it("tones the side badge by resolved side", async () => {
    const card = () => screen.getByTestId("pattern-strategy-current-card");
    const badge = () => card().querySelector("[data-tone]") as HTMLElement;

    const long = renderPanel({ side: "long" });
    expect(within(card()).getByText("Long")).toBeInTheDocument();
    expect(badge().style.color).toBe(palette.POSITIVE);
    long.unmount();

    const short = renderPanel({ side: "short" });
    expect(within(card()).getByText("Short")).toBeInTheDocument();
    expect(badge().style.color).toBe(palette.NEGATIVE);
    short.unmount();

    const mixed = renderPanel({
      side: "auto",
      pattern_rules: JSON.stringify([
        { pattern_id: "bear_flag", status: "any", min_confidence: 0 },
        { pattern_id: "bull_flag", status: "any", min_confidence: 0 },
      ]),
    });
    expect(within(card()).getByText("Mixed — choose Long or Short")).toBeInTheDocument();
    expect(badge().style.color).toBe(palette.WARNING);
    mixed.unmount();
  });

  it("renders the meta line for a held bracket trade with SL, TP and R:R", () => {
    renderPanel({
      holding_bars: 3,
      stop_loss_pct: 2.5,
      take_profit_pct: 10,
      exit_mode: "bracket",
      rr_target: 2,
    });

    const meta = screen.getByTestId("pattern-strategy-current-meta");
    expect(meta).toHaveTextContent("1 pattern");
    expect(meta).toHaveTextContent("1D");
    expect(meta).toHaveTextContent("Hold 3 sessions");
    expect(meta).toHaveTextContent("SL 2.5%");
    expect(meta).toHaveTextContent("TP 10%");
    expect(meta).toHaveTextContent("bracket 1:2");
  });

  it("renders same-day close and omits risk/B:R segments when they are off", () => {
    renderPanel({ holding_bars: 1, stop_loss_pct: 0, take_profit_pct: 0, exit_mode: "hold" });

    const meta = screen.getByTestId("pattern-strategy-current-meta");
    expect(meta).toHaveTextContent("Exit same-day close");
    expect(meta.textContent).not.toContain("SL ");
    expect(meta.textContent).not.toContain("TP ");
    expect(meta.textContent).not.toContain("bracket");
  });
});
