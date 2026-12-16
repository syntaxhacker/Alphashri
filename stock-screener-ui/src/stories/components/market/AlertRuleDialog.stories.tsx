import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { Text } from "@/ui";
import {
  AlertRuleDialog,
  type AlertRuleDialogExistingRule,
  type AlertRuleDraft,
} from "@/components/market/AlertRuleDialog";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { SNAPSHOT_LABEL } from "../charts/market.fixtures";

type AlertScenario = "create" | "edit" | "smaCross" | "usa";

const meta: Meta = {
  title: "App/Components/AlertRuleDialog",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The watchlist alert-rule dialog from src/components/market/AlertRuleDialog.tsx: kind-specific " +
          "threshold fields (price ₹/$ by market, pct 0.1–50%, or the fixed SMA20 daily cross with " +
          "direction), cooldown presets, severity with the Telegram high/critical gate, and the " +
          "existing-rules list with per-rule edit/delete and clear-all. The dialog is props-only — " +
          "save/delete callbacks are the host boundary — so this story records the last action below " +
          "the dialog instead of persisting anything.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

// Fixtures shaped by WatchlistPanel's watchlistRuleToDialogDraft mapping: a
// representable stored rule seeds the form, an unrepresentable one is listed
// with its excluded reason and can be deleted but never edited.
const EXISTING_RULES: AlertRuleDialogExistingRule[] = [
  {
    id: "rule-1",
    label: "Price above ₹1,500",
    draft: {
      id: "rule-1",
      kind: "price_above",
      enabled: true,
      threshold: 1500,
      cooldown_sec: 1800,
      severity: "high",
      telegram: true,
    },
  },
  {
    id: "rule-2",
    label: "Move in day ≥ 2%",
    draft: {
      id: "rule-2",
      kind: "pct_move_day",
      enabled: true,
      threshold: 2,
      cooldown_sec: 900,
      severity: "warning",
      telegram: false,
    },
  },
  {
    id: "rule-3",
    label: "Price crosses (hysteresis)",
    draft: null,
    excludedFromEdit: true,
    excludedReason: "Hysteresis 0.5% is not representable in the dialog.",
  },
];

const alertStory = (scenario: AlertScenario, note: string) =>
  solidStory(() => {
    const [opened, setOpened] = createSignal(true);
    const [lastAction, setLastAction] = createSignal<string | null>(null);
    const noteSave = (draft: AlertRuleDraft) => {
      setLastAction(`Saved draft: ${JSON.stringify(draft)}`);
    };
    return (
      <DemoStack width={640}>
        <DemoPanel
          title="Alert rule dialog"
          detail={SNAPSHOT_LABEL}
          meta={note}
          testId="story-alert-rule-frame"
        >
          <Show when={lastAction()}>
            <Text size="xs" c="dimmed">{lastAction()}</Text>
          </Show>
          <Show when={!opened()}>
            <Text size="xs" c="dimmed">Dialog closed — remount the story to reopen it.</Text>
          </Show>
          {scenario === "create" && (
            <AlertRuleDialog
              opened={opened()}
              onClose={() => setOpened(false)}
              symbol="RELIANCE"
              market="india"
              onSave={noteSave}
            />
          )}
          {scenario === "edit" && (
            <AlertRuleDialog
              opened={opened()}
              onClose={() => setOpened(false)}
              symbol="RELIANCE"
              market="india"
              initialRule={EXISTING_RULES[0]!.draft}
              existingRules={EXISTING_RULES}
              onSave={noteSave}
              onDeleteRule={(ruleId) => {
                setLastAction(`Delete requested: ${ruleId}`);
              }}
              onClearAllRules={() => {
                setLastAction("Clear-all requested");
              }}
            />
          )}
          {scenario === "smaCross" && (
            <AlertRuleDialog
              opened={opened()}
              onClose={() => setOpened(false)}
              symbol="HDFCBANK"
              market="india"
              initialRule={{
                id: "rule-sma",
                kind: "sma20_daily_cross",
                enabled: true,
                operator: "crosses_below",
                timeframe: "1D",
                period: 20,
                cooldown_sec: 14400,
                severity: "warning",
                telegram: false,
              }}
              onSave={noteSave}
            />
          )}
          {scenario === "usa" && (
            <AlertRuleDialog
              opened={opened()}
              onClose={() => setOpened(false)}
              symbol="AAPL"
              market="usa"
              onSave={noteSave}
            />
          )}
        </DemoPanel>
      </DemoStack>
    );
  });

export const Playground: Story = {
  render: () => alertStory("create", "new price alert · RELIANCE (india) · ₹ threshold"),
};

/** Seeded from a stored rule; the existing-rules list carries edit/delete/clear-all. */
export const EditExisting: Story = {
  render: () => alertStory("edit", "editing rule-1 · one excluded rule cannot be seeded"),
};

/** SMA kind swaps the threshold for direction + the fixed period-20 field. */
export const SmaCrossEdit: Story = {
  render: () => alertStory("smaCross", "SMA20 daily cross below · HDFCBANK"),
};

/** USA market switches the threshold prefix and validation copy to $. */
export const UsaCreate: Story = {
  render: () => alertStory("usa", "new price alert · AAPL (usa) · $ threshold"),
};
