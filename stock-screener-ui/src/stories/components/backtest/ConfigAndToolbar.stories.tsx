import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Stack, Text } from "@/ui";
import { BacktestConfig } from "@/components/backtest/BacktestConfig";
import { BacktestToolbar } from "@/components/backtest/BacktestToolbar";
import { CollapsiblePanel } from "@/components/backtest/CollapsiblePanel";
import { ParamInput } from "@/components/backtest/ParamInput";
import { SymbolChips } from "@/components/backtest/SymbolChips";
import { solidStory } from "@/stories/solidStory";
import { BT_STRATEGIES, BT_VARIATIONS, Frame } from "./fixtures";

const meta: Meta = {
  title: "App/Backtest/Config & Toolbar",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Backtest run configuration and its always-visible toolbar strip. All state is local signals fed through the real props; " +
          "no backtest is run and SymbolChips only searches when the story user types (its debounced search is not exercised). " +
          "Excluded from this group: BacktestHistory (see Results & Charts notes) and BacktestPage (page orchestrator).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const ConfigLoaded: Story = {
  name: "Config · loaded variation",
  parameters: { docs: { description: { story: "ORB template selected, two symbols, param inputs rendered, costs on." } } },
  render: () =>
    solidStory(() => {
      const [symbols, setSymbols] = createSignal<string[]>(["NETWEB", "RELIANCE"]);
      const [params, setParams] = createSignal<Record<string, unknown>>({ sl_pct: 1, tp_pct: 2, mode: "long", include_costs: true });
      const [days, setDays] = createSignal(180);
      const [costs, setCosts] = createSignal(true);
      const [save, setSave] = createSignal(false);
      return (
        <Frame width={880}>
          <BacktestConfig
            strategies={BT_STRATEGIES}
            variations={BT_VARIATIONS}
            selectedStrategy="orb"
            selectedVariation="var-orb-base"
            params={params()}
            selectedSymbols={symbols()}
            days={days()}
            includeCosts={costs()}
            isRunning={false}
            saveToHistory={save()}
            onStrategyChange={() => undefined}
            onVariationChange={() => undefined}
            onParamChange={(key, value) => setParams((p) => ({ ...p, [key]: value }))}
            onDaysChange={setDays}
            onIncludeCostsChange={setCosts}
            onSaveToHistoryChange={setSave}
            onSymbolsChange={setSymbols}
            onReset={() => undefined}
            onRun={() => undefined}
            onRunAndSave={() => undefined}
          />
        </Frame>
      );
    }),
};

export const ConfigRunningNoSymbols: Story = {
  name: "Config · running, no symbols",
  parameters: { docs: { description: { story: "Run controls disabled while running / with no symbols; placeholder when no variation is selected." } } },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <BacktestConfig
          strategies={BT_STRATEGIES}
          variations={BT_VARIATIONS}
          selectedStrategy=""
          selectedVariation={null}
          params={{}}
          selectedSymbols={[]}
          days={90}
          includeCosts={false}
          isRunning={true}
          saveToHistory={false}
          onStrategyChange={() => undefined}
          onVariationChange={() => undefined}
          onParamChange={() => undefined}
          onDaysChange={() => undefined}
          onIncludeCostsChange={() => undefined}
          onSaveToHistoryChange={() => undefined}
          onSymbolsChange={() => undefined}
          onReset={() => undefined}
          onRun={() => undefined}
          onRunAndSave={() => undefined}
        />
      </Frame>
    )),
};

export const ToolbarModes: Story = {
  name: "Toolbar · all trades / per trade",
  parameters: { docs: { description: { story: "Chart-mode switch is signal-driven; run state disables actions." } } },
  render: () =>
    solidStory(() => {
      const [mode, setMode] = createSignal<"all" | "trades">("all");
      const [running, setRunning] = createSignal(false);
      return (
        <Frame width={880}>
          <Stack gap="md">
            <BacktestToolbar
              strategyLabel="ORB Base"
              symbolCount={2}
              days={180}
              isRunning={running()}
              canRun
              chartMode={mode()}
              onChartModeChange={setMode}
              onRun={() => setRunning(true)}
              onReset={() => setRunning(false)}
            />
            <Text size="xs" c="dimmed">
              Mode: {mode()} · running: {String(running())} — click Run/Reset or the mode buttons.
            </Text>
          </Stack>
        </Frame>
      );
    }),
};

export const CollapsiblePanels: Story = {
  name: "Collapsible panel · open/closed",
  parameters: { docs: { description: { story: "Right-rail panel headers toggle real local open state." } } },
  render: () =>
    solidStory(() => {
      const [edgeOpen, setEdgeOpen] = createSignal(true);
      const [tradesOpen, setTradesOpen] = createSignal(false);
      return (
        <Frame width={420} height={260}>
          <Stack gap="sm" style={{ height: "100%" }}>
            <CollapsiblePanel id="edge" title="Edge breakdown" badge={<Text size="xs">3</Text>} open={edgeOpen()} onToggle={() => setEdgeOpen((v) => !v)}>
              <Box className="p-2"><Text size="xs">Long edges beat shorts in this frozen run.</Text></Box>
            </CollapsiblePanel>
            <CollapsiblePanel id="trades" title="Trade history" open={tradesOpen()} onToggle={() => setTradesOpen((v) => !v)}>
              <Box className="p-2"><Text size="xs">Hidden until expanded.</Text></Box>
            </CollapsiblePanel>
          </Stack>
        </Frame>
      );
    }),
};

export const ParamInputVariants: Story = {
  name: "ParamInput · number/select/boolean",
  parameters: { docs: { description: { story: "Each ParamInput renders from its StrategyParam spec with signal-backed values." } } },
  render: () =>
    solidStory(() => {
      const [values, setValues] = createSignal<Record<string, unknown>>({ sl_pct: 1.5, mode: "both", include_costs: false });
      const set = (key: string) => (value: unknown) => setValues((v) => ({ ...v, [key]: value }));
      return (
        <Frame width={520}>
          <Stack gap="sm">
            <ParamInput param={{ key: "sl_pct", label: "SL %", type: "number", default: 1, min: 0.1, max: 10, step: 0.1 }} value={values().sl_pct} onChange={set("sl_pct")} />
            <ParamInput param={{ key: "mode", label: "Mode", type: "select", default: "long", options: ["long", "both"] }} value={values().mode} onChange={set("mode")} />
            <ParamInput param={{ key: "include_costs", label: "Costs", type: "boolean", default: true }} value={values().include_costs} onChange={set("include_costs")} />
            <Text size="xs" c="dimmed">{JSON.stringify(values())}</Text>
          </Stack>
        </Frame>
      );
    }),
};

export const SymbolChipsStates: Story = {
  name: "SymbolChips · selected overflow / empty",
  parameters: { docs: { description: { story: "Seven selected symbols collapse to five chips plus an expand badge; empty selection shows only the picker." } } },
  render: () =>
    solidStory(() => {
      const [symbols, setSymbols] = createSignal<string[]>(["NETWEB", "RELIANCE", "TCS", "INFY", "SBILIFE", "POWERGRID", "TATAMOTORS"]);
      return (
        <Frame width={880}>
          <Stack gap="md">
            <SymbolChips selectedSymbols={symbols()} onSymbolsChange={setSymbols} />
            <Text size="xs" c="dimmed">Removing chips updates the signal above; typing in the picker would search the symbol API and is not exercised.</Text>
            <SymbolChips selectedSymbols={[]} onSymbolsChange={() => undefined} />
          </Stack>
        </Frame>
      );
    }),
};
