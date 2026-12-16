import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Stack, Text } from "@/ui";
import { BacktestConfig } from "@/components/backtest/BacktestConfig";
import { BacktestToolbar } from "@/components/backtest/BacktestToolbar";
import { CollapsiblePanel } from "@/components/backtest/CollapsiblePanel";
import { ParamInput } from "@/components/backtest/ParamInput";
import { SymbolChips } from "@/components/backtest/SymbolChips";
import { solidStory } from "@/stories/solidStory";
import {
  BacktestFrame,
  STORY_RAIL_WIDTH,
  STORY_STRATEGIES,
  STORY_VARIATIONS,
} from "./BacktestStoryFixtures";

const meta: Meta = {
  title: "App/Backtest/Config & Toolbar",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Backtest run configuration and its always-visible toolbar strip. Config mounts inside the right rail's " +
          "\"Config\" collapsible panel (440px) exactly as on BacktestPage; the toolbar spans the full width above " +
          "the chart. All state is local signals fed through the real props — no backtest is run, and SymbolChips " +
          "only searches when the story user types (its debounced search is not exercised).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const noop = () => undefined;

export const ConfigLoaded: Story = {
  name: "Loaded · config panel, ORB template with NETWEB + SBILIFE",
  parameters: {
    docs: {
      description: {
        story:
          "The Config rail panel open at its real 440px width: ORB Base variation, NETWEB + SBILIFE chips, generated " +
          "ORB param fields, 180 days, costs on. Param edits, days and chips are signal-driven; Run is inert here.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [open, setOpen] = createSignal(true);
      const [symbols, setSymbols] = createSignal<string[]>(["NETWEB", "SBILIFE"]);
      const [params, setParams] = createSignal<Record<string, unknown>>({ sl_pct: 1, tp_pct: 2, mode: "long", include_costs: true });
      const [days, setDays] = createSignal(180);
      const [costs, setCosts] = createSignal(true);
      const [save, setSave] = createSignal(false);
      return (
        <BacktestFrame width={STORY_RAIL_WIDTH} height={720}>
          <CollapsiblePanel id="config" title="Config" open={open()} onToggle={() => setOpen((v) => !v)}>
            <BacktestConfig
              strategies={STORY_STRATEGIES}
              variations={STORY_VARIATIONS}
              selectedStrategy="orb"
              selectedVariation="var-orb-base"
              params={params()}
              selectedSymbols={symbols()}
              days={days()}
              includeCosts={costs()}
              isRunning={false}
              saveToHistory={save()}
              onStrategyChange={noop}
              onVariationChange={noop}
              onParamChange={(key, value) => setParams((p) => ({ ...p, [key]: value }))}
              onDaysChange={setDays}
              onIncludeCostsChange={setCosts}
              onSaveToHistoryChange={setSave}
              onSymbolsChange={setSymbols}
              onReset={noop}
              onRun={noop}
              onRunAndSave={noop}
            />
          </CollapsiblePanel>
        </BacktestFrame>
      );
    }),
};

export const ConfigRunningNoSymbols: Story = {
  name: "Running · config disabled, no symbols, no variation",
  parameters: {
    docs: {
      description: {
        story:
          "Run controls disabled while running and with no symbols selected; no variation chosen (placeholder) and " +
          "costs off — the inert pre-run guard state, in the same rail panel.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [open, setOpen] = createSignal(true);
      return (
        <BacktestFrame width={STORY_RAIL_WIDTH} height={640}>
          <CollapsiblePanel id="config" title="Config" open={open()} onToggle={() => setOpen((v) => !v)}>
            <BacktestConfig
              strategies={STORY_STRATEGIES}
              variations={STORY_VARIATIONS}
              selectedStrategy=""
              selectedVariation={null}
              params={{}}
              selectedSymbols={[]}
              days={90}
              includeCosts={false}
              isRunning={true}
              saveToHistory={false}
              onStrategyChange={noop}
              onVariationChange={noop}
              onParamChange={noop}
              onDaysChange={noop}
              onIncludeCostsChange={noop}
              onSaveToHistoryChange={noop}
              onSymbolsChange={noop}
              onReset={noop}
              onRun={noop}
              onRunAndSave={noop}
            />
          </CollapsiblePanel>
        </BacktestFrame>
      );
    }),
};

export const ToolbarDefault: Story = {
  name: "Default · toolbar, all-trades mode, run ready",
  parameters: {
    docs: {
      description: {
        story:
          "The full-width toolbar above the chart: ORB Base · 2 symbols · 180d, chart-mode switch and Run/Reset on " +
          "real local signals — click Run to see the running state, Reset to come back.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [mode, setMode] = createSignal<"all" | "trades">("all");
      const [running, setRunning] = createSignal(false);
      return (
        <BacktestFrame width={1200}>
          <Stack gap="sm">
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
        </BacktestFrame>
      );
    }),
};

export const ToolbarRunning: Story = {
  name: "Running · toolbar actions disabled mid-run",
  parameters: {
    docs: {
      description: {
        story: "Frozen running state: Run/Reset and the mode switch are disabled while a backtest is in flight.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={1200}>
        <BacktestToolbar
          strategyLabel="ORB Base"
          symbolCount={2}
          days={180}
          isRunning={true}
          canRun={false}
          chartMode="all"
          onChartModeChange={noop}
          onRun={noop}
          onReset={noop}
        />
      </BacktestFrame>
    )),
};

export const CollapsiblePanels: Story = {
  name: "Interactive · collapsible rail panels open and closed",
  parameters: {
    docs: {
      description: {
        story:
          "Two rail panels at 440px (Edge breakdown open, Trade history closed) toggling real local open state; " +
          "bodies are one-line fixtures — the full panel bodies have their own groups.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [edgeOpen, setEdgeOpen] = createSignal(true);
      const [tradesOpen, setTradesOpen] = createSignal(false);
      return (
        <BacktestFrame width={STORY_RAIL_WIDTH} height={420}>
          <Stack gap="sm" style={{ height: "100%" }}>
            <CollapsiblePanel id="edge" title="Edge breakdown" badge={<Text size="xs">3</Text>} open={edgeOpen()} onToggle={() => setEdgeOpen((v) => !v)}>
              <Box className="p-2"><Text size="xs">Best window 09–10 · NETWEB net +₹166 over 4 trades.</Text></Box>
            </CollapsiblePanel>
            <CollapsiblePanel id="trades" title="Trade history" open={tradesOpen()} onToggle={() => setTradesOpen((v) => !v)}>
              <Box className="p-2"><Text size="xs">Hidden until expanded.</Text></Box>
            </CollapsiblePanel>
          </Stack>
        </BacktestFrame>
      );
    }),
};

// Mirror of BacktestConfig's Field (non-inline variant): visible uppercase label
// above the control with gap-1. Standalone ParamInput only aria-labels, so the
// story must supply this context exactly as Config does (D3).
function StoryField(props: { label: string; children: import("solid-js").JSX.Element }) {
  return (
    <Box className="flex flex-col gap-1 min-w-0">
      <Text size="xs" c="dimmed" fw={700} style={{ "letter-spacing": "0.5px", "text-transform": "uppercase", "line-height": 1.2 }}>
        {props.label}
      </Text>
      {props.children}
    </Box>
  );
}

export const ParamInputVariants: Story = {
  name: "Interactive · ParamInput number, select and boolean",
  parameters: {
    docs: {
      description: {
        story:
          "Each ParamInput renders from its StrategyParam spec inside the same Field-labelled two-column grid " +
          "BacktestConfig wraps it in (boolean centred in the 30px control band), with signal-backed values; " +
          "the readout line shows the exact value map a Config run would submit.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [values, setValues] = createSignal<Record<string, unknown>>({ sl_pct: 1.5, mode: "both", include_costs: false });
      const set = (key: string) => (value: unknown) => setValues((v) => ({ ...v, [key]: value }));
      return (
        <BacktestFrame width={STORY_RAIL_WIDTH}>
          <Stack gap="sm">
            <Box className="grid grid-cols-2 gap-2 items-start">
              <StoryField label="SL %">
                <ParamInput param={{ key: "sl_pct", label: "SL %", type: "number", default: 1, min: 0.1, max: 10, step: 0.1 }} value={values().sl_pct} onChange={set("sl_pct")} />
              </StoryField>
              <StoryField label="Mode">
                <ParamInput param={{ key: "mode", label: "Mode", type: "select", default: "long", options: ["long", "both"] }} value={values().mode} onChange={set("mode")} />
              </StoryField>
              <StoryField label="Include costs">
                <Box className="flex min-h-[30px] items-center">
                  <ParamInput param={{ key: "include_costs", label: "Include costs", type: "boolean", default: true }} value={values().include_costs} onChange={set("include_costs")} />
                </Box>
              </StoryField>
            </Box>
            <Text size="xs" c="dimmed">{JSON.stringify(values())}</Text>
          </Stack>
        </BacktestFrame>
      );
    }),
};

export const SymbolChipsStates: Story = {
  name: "Interactive · SymbolChips overflow collapsed, and empty",
  parameters: {
    docs: {
      description: {
        story:
          "Seven selected symbols at the config field's 440px width collapse to five chips plus an expand badge; " +
          "removing chips updates the signal. The empty selection below shows only the picker.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [symbols, setSymbols] = createSignal<string[]>(["NETWEB", "SBILIFE", "RELIANCE", "TCS", "INFY", "POWERGRID", "TATAMOTORS"]);
      return (
        <BacktestFrame width={STORY_RAIL_WIDTH}>
          <Stack gap="md">
            <SymbolChips selectedSymbols={symbols()} onSymbolsChange={setSymbols} />
            <Text size="xs" c="dimmed">Removing chips updates the signal above; typing in the picker would search the symbol API and is not exercised.</Text>
            <SymbolChips selectedSymbols={[]} onSymbolsChange={noop} />
          </Stack>
        </BacktestFrame>
      );
    }),
};
