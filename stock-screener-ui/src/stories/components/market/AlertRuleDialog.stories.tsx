import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show, type JSX } from "solid-js";
import { Text } from "@/ui";
import {
  AlertRuleDialog,
  type AlertRuleDialogExistingRule,
  type AlertRuleDraft,
} from "@/components/market/AlertRuleDialog";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame } from "../charts/chartStoryFrame";
import { SNAPSHOT_LABEL } from "../charts/market.fixtures";

const meta: Meta = {
  title: "App/Market/AlertRuleDialog",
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
          "the dialog instead of persisting anything. No loading/error props exist on the dialog.",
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

const alertStory = (renderDialog: (opened: () => boolean, close: () => void, noteSave: (d: AlertRuleDraft) => void, noteAction: (a: string) => void) => JSX.Element, title: string, detail: string) =>
  solidStory(() => {
    const [opened, setOpened] = createSignal(true);
    const [lastAction, setLastAction] = createSignal<string | null>(null);
    const noteSave = (draft: AlertRuleDraft) => {
      setLastAction(`Saved draft: ${JSON.stringify(draft)}`);
    };
    return (
      <ChartStoryFrame width={880} title={title} detail={`${SNAPSHOT_LABEL} · ${detail}`}>
        <Show when={lastAction()}>
          <Text size="xs" c="dimmed">{lastAction()}</Text>
        </Show>
        <Show when={!opened()}>
          <Text size="xs" c="dimmed">Dialog closed — remount the story to reopen it.</Text>
        </Show>
        {renderDialog(opened, () => setOpened(false), noteSave, setLastAction)}
      </ChartStoryFrame>
    );
  });

export const CreateIndia: Story = {
  name: "Create · RELIANCE (₹ threshold)",
  render: () =>
    alertStory(
      (opened, onClose, onSave) => (
        <AlertRuleDialog opened={opened()} onClose={onClose} symbol="RELIANCE" market="india" onSave={onSave} />
      ),
      "Alert rule dialog · create",
      "new price alert · RELIANCE (india) · ₹ threshold",
    ),
};

/** Seeded from a stored rule; the existing-rules list carries edit/delete/clear-all. */
export const EditExisting: Story = {
  name: "Edit · stored rule with existing-rules list",
  render: () =>
    alertStory(
      (opened, onClose, onSave, noteAction) => (
        <AlertRuleDialog
          opened={opened()}
          onClose={onClose}
          symbol="RELIANCE"
          market="india"
          initialRule={EXISTING_RULES[0]!.draft}
          existingRules={EXISTING_RULES}
          onSave={onSave}
          onDeleteRule={(ruleId) => noteAction(`Delete requested: ${ruleId}`)}
          onClearAllRules={() => noteAction("Clear-all requested")}
        />
      ),
      "Alert rule dialog · edit",
      "editing rule-1 · one excluded rule cannot be seeded",
    ),
};

/** SMA kind swaps the threshold for direction + the fixed period-20 field. */
export const SmaCrossEdit: Story = {
  name: "Edit · SMA20 daily cross below",
  render: () =>
    alertStory(
      (opened, onClose, onSave) => (
        <AlertRuleDialog
          opened={opened()}
          onClose={onClose}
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
          onSave={onSave}
        />
      ),
      "Alert rule dialog · SMA cross",
      "SMA20 daily cross below · HDFCBANK",
    ),
};

/** USA market switches the threshold prefix and validation copy to $. */
export const UsaCreate: Story = {
  name: "Create · AAPL (usa, $ threshold)",
  render: () =>
    alertStory(
      (opened, onClose, onSave) => (
        <AlertRuleDialog opened={opened()} onClose={onClose} symbol="AAPL" market="usa" onSave={onSave} />
      ),
      "Alert rule dialog · create (usa)",
      "new price alert · AAPL (usa) · $ threshold",
    ),
};
