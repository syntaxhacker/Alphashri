// @vitest-environment happy-dom
import { describe, expect, it, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import {
  AlertRuleDialog,
  type AlertRuleDialogProps,
  type AlertRuleDraft,
} from "./AlertRuleDialog";

function renderDialog(props: Partial<AlertRuleDialogProps> = {}) {
  const onClose = vi.fn();
  const onSave = vi.fn();
  const utils = render(() => (
    <UIProvider>
      <AlertRuleDialog
        opened
        onClose={onClose}
        symbol="RELIANCE"
        market="india"
        onSave={onSave}
        {...props}
      />
    </UIProvider>
  ));
  return { onClose, onSave, ...utils };
}

function nativeSelect(testId: string): HTMLSelectElement {
  return screen.getByTestId(testId).querySelector("select") as HTMLSelectElement;
}

function setSelect(testId: string, value: string) {
  fireEvent.input(nativeSelect(testId), { target: { value } });
}

function thresholdInput(): HTMLInputElement {
  return screen.getByTestId("alert-rule-threshold-input") as HTMLInputElement;
}

function setThreshold(value: string) {
  fireEvent.input(thresholdInput(), { target: { value } });
}

function saveButton(): HTMLElement {
  return screen.getByTestId("alert-rule-save");
}

afterEach(() => cleanup());

describe("AlertRuleDialog", () => {
  it("renders nothing when closed and marks the first field for kit autofocus when open", () => {
    const closed = renderDialog({ opened: false });
    expect(screen.queryByTestId("alert-rule-dialog")).toBeNull();
    closed.unmount();

    const { container } = renderDialog();
    expect(screen.getByTestId("alert-rule-dialog")).toBeInTheDocument();
    expect(container.querySelector("[data-autofocus]")).toBeTruthy();
    expect(screen.getByTestId("alert-rule-dialog")).toHaveTextContent("RELIANCE");
    expect(screen.getByTestId("alert-rule-dialog")).toHaveTextContent("india");
  });

  it("switches kind-specific fields per kind", () => {
    renderDialog();

    // Default price kind: threshold only.
    expect(thresholdInput()).toBeInTheDocument();
    expect(screen.queryByTestId("alert-rule-direction")).toBeNull();
    expect(screen.queryByTestId("alert-rule-period")).toBeNull();

    // Pct kind: threshold becomes a percentage.
    setSelect("alert-rule-kind", "pct_move_5m");
    expect(thresholdInput()).toBeInTheDocument();
    expect(screen.getByText(/Enter a percentage between 0\.1% and 50%/)).toBeInTheDocument();
    expect(screen.getByTestId("alert-rule-threshold").textContent).toContain("%");

    setSelect("alert-rule-kind", "pct_move_day");
    expect(thresholdInput()).toBeInTheDocument();

    // SMA kind: direction + fixed period 20, no threshold.
    setSelect("alert-rule-kind", "sma20_daily_cross");
    expect(screen.queryByTestId("alert-rule-threshold")).toBeNull();
    expect(nativeSelect("alert-rule-direction").value).toBe("crosses_above");
    const period = screen.getByTestId("alert-rule-period") as HTMLInputElement;
    expect(period).toBeDisabled();
    expect(period).toHaveValue("20");

    setSelect("alert-rule-direction", "crosses_below");
    expect(nativeSelect("alert-rule-direction").value).toBe("crosses_below");

    // Back to a price kind: threshold returns.
    setSelect("alert-rule-kind", "price_below");
    expect(thresholdInput()).toBeInTheDocument();
    expect(screen.queryByTestId("alert-rule-direction")).toBeNull();
  });

  it("defaults pct_move_1m threshold to 0.5 and saves it as a pct draft", async () => {
    const { onSave, onClose } = renderDialog();

    setSelect("alert-rule-kind", "pct_move_1m");
    expect(thresholdInput()).toHaveValue(0.5);
    expect(saveButton()).not.toBeDisabled();

    fireEvent.click(saveButton());
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ kind: "pct_move_1m", threshold: 0.5 });
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("validates threshold (empty/0/negative) with aria-describedby and disables Save", async () => {
    renderDialog();

    const input = thresholdInput();
    expect(screen.getByText(/Enter a price above ₹0/)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();
    expect(input).toHaveAttribute("aria-invalid", "true");
    const describedBy = input.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!.split(/\s+/)[0]!)).toHaveTextContent(
      /above ₹0/,
    );

    setThreshold("0");
    await waitFor(() => expect(screen.getByText(/Enter a price above ₹0/)).toBeInTheDocument());
    expect(saveButton()).toBeDisabled();

    setThreshold("-5");
    await waitFor(() => expect(thresholdInput()).toHaveValue(-5));
    expect(screen.getByText(/Enter a price above ₹0/)).toBeInTheDocument();
    expect(saveButton()).toBeDisabled();

    setThreshold("2500");
    await waitFor(() => expect(saveButton()).not.toBeDisabled());
    expect(screen.queryByText(/Enter a price above ₹0/)).toBeNull();
  });

  it("enforces 0.1-50% bounds for every pct kind (0.09/50.1 block, 0.1/50 save)", async () => {
    const { onSave } = renderDialog();
    const cases: Array<[string, boolean]> = [
      ["0", false],
      ["0.09", false],
      ["0.1", true],
      ["50", true],
      ["50.1", false],
    ];
    for (const kind of ["pct_move_1m", "pct_move_5m", "pct_move_day"]) {
      setSelect("alert-rule-kind", kind);
      for (const [value, valid] of cases) {
        setThreshold(value);
        if (valid) {
          await waitFor(() => expect(saveButton()).not.toBeDisabled());
        } else {
          await waitFor(() => expect(saveButton()).toBeDisabled());
        }
      }
    }
    expect(screen.getByText(/Enter a percentage between 0\.1% and 50%/)).toBeInTheDocument();

    setThreshold("0.1");
    await waitFor(() => expect(saveButton()).not.toBeDisabled());
    fireEvent.click(saveButton());
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0][0]).toMatchObject({ kind: "pct_move_day", threshold: 0.1 });
  });

  it("renders $ prefix and $0 error copy for usa market", () => {
    renderDialog({ symbol: "AAPL", market: "usa" });
    const text = screen.getByTestId("alert-rule-threshold").textContent ?? "";
    expect(text).toContain("$");
    expect(text).not.toContain("₹");
    expect(screen.getByText(/Enter a price above \$0\./)).toBeInTheDocument();
  });

  it("gates the Telegram switch to high+ severity and clears it below the floor", async () => {
    renderDialog();
    setThreshold("2500");

    const telegram = screen.getByTestId("alert-rule-telegram") as HTMLInputElement;
    expect(telegram).toBeDisabled();
    expect(screen.getByText(/Telegram needs high or critical severity/)).toBeInTheDocument();

    setSelect("alert-rule-severity", "high");
    await waitFor(() => expect(telegram).not.toBeDisabled());

    fireEvent.click(telegram);
    await waitFor(() => expect(telegram).toBeChecked());

    setSelect("alert-rule-severity", "info");
    await waitFor(() => expect(telegram).toBeDisabled());
    expect(telegram).not.toBeChecked();
    expect(screen.getByText(/Telegram needs high or critical severity/)).toBeInTheDocument();
  });

  it("emits the exact draft on save, mapping the cooldown preset to seconds", async () => {
    const { onSave, onClose } = renderDialog();

    setThreshold("2500");
    await waitFor(() => expect(saveButton()).not.toBeDisabled());
    setSelect("alert-rule-cooldown", "3600");
    setSelect("alert-rule-severity", "high");
    fireEvent.click(screen.getByTestId("alert-rule-telegram"));
    await waitFor(() =>
      expect(screen.getByTestId("alert-rule-telegram")).toBeChecked(),
    );

    fireEvent.click(saveButton());

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({
      kind: "price_above",
      enabled: true,
      threshold: 2500,
      cooldown_sec: 3600,
      severity: "high",
      telegram: true,
    } satisfies AlertRuleDraft);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("emits an SMA draft with operator, timeframe and fixed period 20", async () => {
    const { onSave, onClose } = renderDialog();

    setSelect("alert-rule-kind", "sma20_daily_cross");
    setSelect("alert-rule-direction", "crosses_below");
    setSelect("alert-rule-cooldown", "14400");
    await waitFor(() => expect(saveButton()).not.toBeDisabled());

    fireEvent.click(saveButton());

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    const draft = onSave.mock.calls[0]![0] as AlertRuleDraft;
    expect(draft).toEqual({
      kind: "sma20_daily_cross",
      enabled: true,
      operator: "crosses_below",
      timeframe: "1D",
      period: 20,
      cooldown_sec: 14400,
      severity: "warning",
      telegram: false,
    });
    expect(draft).not.toHaveProperty("threshold");
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });

  it("prefills edit mode from initialRule and preserves its id on save", async () => {
    const initialRule: AlertRuleDraft = {
      id: "rule-1",
      kind: "pct_move_day",
      enabled: true,
      threshold: 5,
      cooldown_sec: 1800,
      severity: "critical",
      telegram: true,
    };
    const { onSave } = renderDialog({ initialRule });

    expect(screen.getByTestId("alert-rule-dialog")).toHaveTextContent("Edit alert");
    expect(nativeSelect("alert-rule-kind").value).toBe("pct_move_day");
    expect(thresholdInput()).toHaveValue(5);
    expect(nativeSelect("alert-rule-cooldown").value).toBe("1800");
    expect(nativeSelect("alert-rule-severity").value).toBe("critical");
    expect(screen.getByTestId("alert-rule-telegram")).toBeChecked();
    expect(saveButton()).toHaveTextContent("Save changes");

    fireEvent.click(saveButton());
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith(initialRule);
  });

  it("close discards the draft without calling onSave", () => {
    const { onClose, onSave } = renderDialog();

    setThreshold("2500");
    fireEvent.click(screen.getByTestId("alert-rule-cancel"));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSave).not.toHaveBeenCalled();
  });

  it("closes as soon as onSave resolves (the panel's optimistic-apply signal), without waiting for the underlying server save", async () => {
    let serverSettled = false;
    const serverGate = new Promise<boolean>((resolve) => {
      void resolve;
    });
    void serverGate.then(() => {
      serverSettled = true;
    });
    const onSave = vi.fn(async () => {
      await Promise.resolve();
    });
    const onClose = vi.fn();
    renderDialog({ onSave: onSave as AlertRuleDialogProps["onSave"], onClose });

    setThreshold("2500");
    await waitFor(() => expect(saveButton()).not.toBeDisabled());
    fireEvent.click(saveButton());

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(serverSettled).toBe(false);
  });

  it("keeps the dialog open with the error when onSave rejects", async () => {
    const onSave = vi.fn(async () => {
      throw new Error("Server rejected the rule");
    });
    const onClose = vi.fn();
    renderDialog({ onSave: onSave as AlertRuleDialogProps["onSave"], onClose });

    setThreshold("2500");
    await waitFor(() => expect(saveButton()).not.toBeDisabled());
    fireEvent.click(saveButton());

    await waitFor(() =>
      expect(screen.getByTestId("alert-rule-save-error")).toHaveTextContent(
        "Server rejected the rule",
      ),
    );
    expect(screen.getByTestId("alert-rule-dialog")).toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Server rejected the rule");
    expect(onClose).not.toHaveBeenCalled();
    expect(thresholdInput()).toHaveValue(2500);
  });

  it("defaults Enabled checked on create and saves enabled:false when unchecked", async () => {
    const { onSave } = renderDialog();
    const enabled = screen.getByTestId("alert-rule-enabled") as HTMLInputElement;
    expect(enabled).toBeChecked();

    setThreshold("2500");
    await waitFor(() => expect(saveButton()).not.toBeDisabled());
    fireEvent.click(enabled);
    await waitFor(() => expect(enabled).not.toBeChecked());

    fireEvent.click(saveButton());
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave.mock.calls[0]![0]).toMatchObject({ enabled: false });
  });

  it("seeds Enabled unchecked for an existing disabled rule and re-enables on check+save", async () => {
    const initialRule: AlertRuleDraft = {
      id: "rule-disabled",
      kind: "price_above",
      enabled: false,
      threshold: 2500,
      cooldown_sec: 300,
      severity: "warning",
      telegram: false,
    };
    const { onSave } = renderDialog({ initialRule });
    const enabled = screen.getByTestId("alert-rule-enabled") as HTMLInputElement;
    expect(enabled).not.toBeChecked();

    fireEvent.click(enabled);
    await waitFor(() => expect(enabled).toBeChecked());
    fireEvent.click(saveButton());

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({ ...initialRule, enabled: true });
  });

  it("unchecking Enabled on an enabled rule saves enabled:false with its id preserved", async () => {
    const initialRule: AlertRuleDraft = {
      id: "rule-1",
      kind: "price_above",
      enabled: true,
      threshold: 2500,
      cooldown_sec: 300,
      severity: "warning",
      telegram: false,
    };
    const { onSave } = renderDialog({ initialRule });
    const enabled = screen.getByTestId("alert-rule-enabled") as HTMLInputElement;
    expect(enabled).toBeChecked();

    fireEvent.click(enabled);
    await waitFor(() => expect(enabled).not.toBeChecked());
    fireEvent.click(saveButton());

    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith({ ...initialRule, enabled: false });
  });
});
