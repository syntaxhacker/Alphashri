// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import {
  IndexAlertsSection,
  describeIndexAlert,
  indexAlertDraftToItem,
  validateIndexAlertDraft,
  type IndexAlertsClient,
} from "./IndexAlertsSection";
import type { IndexAlert, IndexAlertsResponse } from "../../api/notifier";
import { ApiError } from "../../api/apiError";

function levelAlert(overrides: Partial<IndexAlert> = {}): IndexAlert {
  return {
    id: "level-1",
    index: "NIFTY",
    kind: "level",
    level: 24500.5,
    direction: "any",
    enabled: true,
    cooldown_sec: null,
    threshold_pct: null,
    window_min: null,
    ...overrides,
  };
}

function moveAlert(overrides: Partial<IndexAlert> = {}): IndexAlert {
  return {
    id: "move-1",
    index: "NIFTY",
    kind: "constituent_move",
    level: null,
    direction: "any",
    enabled: true,
    cooldown_sec: null,
    threshold_pct: 0.5,
    window_min: 5,
    ...overrides,
  };
}

function response(items: IndexAlert[], revision = "rev-1"): IndexAlertsResponse {
  return { items, revision, base_revision: revision };
}

/** Save mock that echoes the request rows back as the stored list. */
function echoSave(revision = "rev-2") {
  return vi.fn(async (items: IndexAlert[]) => response(items, revision));
}

function renderSection(
  client: Partial<IndexAlertsClient>,
  props: { defaultOpen?: boolean } = {},
) {
  return render(() => (
    <UIProvider>
      <IndexAlertsSection defaultOpen={props.defaultOpen ?? true} client={client} />
    </UIProvider>
  ));
}

function combobox(testId: string): HTMLElement {
  return within(screen.getByTestId(testId)).getByRole("combobox");
}

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("IndexAlertsSection", () => {
  it("stays collapsed (no request) until opened", async () => {
    const load = vi.fn(async () => response([]));
    renderSection({ load }, { defaultOpen: false });

    expect(load).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByTestId("index-alerts-toggle"));
    await waitFor(() => expect(load).toHaveBeenCalledTimes(1));
    expect(await screen.findByTestId("index-alerts-empty")).toBeInTheDocument();
  });

  it("renders the saved rules with a readable description", async () => {
    const load = vi.fn(async () => response([levelAlert(), moveAlert()]));
    renderSection({ load });

    expect(await screen.findByTestId("index-alert-row-level-1")).toBeInTheDocument();
    expect(screen.getByTestId("index-alert-description-level-1")).toHaveTextContent(
      "crosses 24,500.5",
    );
    expect(screen.getByTestId("index-alert-description-move-1")).toHaveTextContent(
      "any stock moves ≥ 0.5% in 5 min",
    );
  });

  it("shows the empty state when no rules are stored", async () => {
    renderSection({ load: vi.fn(async () => response([])) });
    expect(await screen.findByTestId("index-alerts-empty")).toBeInTheDocument();
  });

  it("validates a level rule before saving", async () => {
    const save = vi.fn();
    renderSection({ load: vi.fn(async () => response([])), save });
    await screen.findByTestId("index-alerts-empty");

    await fireEvent.input(combobox("index-alerts-kind"), { target: { value: "level" } });
    await fireEvent.click(screen.getByTestId("index-alerts-add"));

    expect(screen.getByTestId("index-alerts-form-error")).toHaveTextContent(
      "Level must be a positive number.",
    );
    expect(save).not.toHaveBeenCalled();
  });

  it("validates the threshold range before saving", async () => {
    const save = vi.fn();
    renderSection({ load: vi.fn(async () => response([])), save });
    await screen.findByTestId("index-alerts-empty");

    await fireEvent.input(screen.getByTestId("index-alerts-threshold-input"), {
      target: { value: "0" },
    });
    await fireEvent.click(screen.getByTestId("index-alerts-add"));

    expect(screen.getByTestId("index-alerts-form-error")).toHaveTextContent(
      "Threshold must be greater than 0%.",
    );
    expect(save).not.toHaveBeenCalled();
  });

  it("submits the canonical constituent-move payload with the read revision", async () => {
    const save = echoSave();
    renderSection({ load: vi.fn(async () => response([])), save });
    await screen.findByTestId("index-alerts-empty");

    await fireEvent.input(combobox("index-alerts-index"), { target: { value: "BANKNIFTY" } });
    await fireEvent.input(screen.getByTestId("index-alerts-threshold-input"), {
      target: { value: "0.5" },
    });
    await fireEvent.input(combobox("index-alerts-direction"), { target: { value: "up" } });
    await fireEvent.click(screen.getByTestId("index-alerts-add"));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const [items, options] = save.mock.calls[0] as [IndexAlert[], { baseRevision?: string }];
    expect(options).toEqual({ baseRevision: "rev-1" });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      index: "BANKNIFTY",
      kind: "constituent_move",
      direction: "up",
      enabled: true,
      threshold_pct: 0.5,
      window_min: 5,
      level: null,
    });
    expect(typeof items[0].id).toBe("string");
    expect(items[0].id.length).toBeGreaterThan(0);
    expect(await screen.findByTestId(`index-alert-row-${items[0].id}`)).toBeInTheDocument();
  });

  it("submits a level rule without move-only fields", async () => {
    const save = echoSave();
    renderSection({ load: vi.fn(async () => response([])), save });
    await screen.findByTestId("index-alerts-empty");

    await fireEvent.input(combobox("index-alerts-kind"), { target: { value: "level" } });
    await fireEvent.input(screen.getByTestId("index-alerts-level-input"), {
      target: { value: "24500.5" },
    });
    await fireEvent.input(combobox("index-alerts-direction"), { target: { value: "above" } });
    await fireEvent.click(screen.getByTestId("index-alerts-add"));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const [items] = save.mock.calls[0] as [IndexAlert[]];
    expect(items[0]).toMatchObject({
      kind: "level",
      level: 24500.5,
      direction: "above",
      threshold_pct: null,
      window_min: null,
    });
  });

  it("persists an enable toggle as a full-list save", async () => {
    const save = echoSave();
    renderSection({ load: vi.fn(async () => response([moveAlert()])), save });
    await screen.findByTestId("index-alert-row-move-1");

    await fireEvent.click(screen.getByTestId("index-alert-enabled-move-1"));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const [items] = save.mock.calls[0] as [IndexAlert[]];
    expect(items).toEqual([{ ...moveAlert(), enabled: false }]);
    await waitFor(() =>
      expect(screen.getByTestId("index-alert-enabled-move-1")).not.toBeChecked(),
    );
  });

  it("persists a delete as a full-list save without the row", async () => {
    const save = echoSave();
    renderSection({
      load: vi.fn(async () => response([levelAlert(), moveAlert()])),
      save,
    });
    await screen.findByTestId("index-alert-row-level-1");

    await fireEvent.click(screen.getByTestId("index-alert-delete-level-1"));

    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const [items] = save.mock.calls[0] as [IndexAlert[]];
    expect(items.map((item) => item.id)).toEqual(["move-1"]);
    await waitFor(() =>
      expect(screen.queryByTestId("index-alert-row-level-1")).not.toBeInTheDocument(),
    );
  });

  it("shows a load error with retry", async () => {
    const load = vi
      .fn<[], Promise<IndexAlertsResponse>>()
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce(response([moveAlert()]));
    renderSection({ load });

    expect(await screen.findByTestId("index-alerts-error")).toHaveTextContent("boom");
    await fireEvent.click(screen.getByTestId("index-alerts-retry"));
    expect(await screen.findByTestId("index-alert-row-move-1")).toBeInTheDocument();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("refreshes the list and explains a revision conflict", async () => {
    const load = vi.fn(async () => response([moveAlert()]));
    const save = vi
      .fn<[IndexAlert[]], Promise<IndexAlertsResponse>>()
      .mockRejectedValue(new ApiError("index_alerts_conflict", 409));
    renderSection({ load, save });
    await screen.findByTestId("index-alert-row-move-1");

    await fireEvent.click(screen.getByTestId("index-alert-delete-move-1"));

    expect(await screen.findByTestId("index-alerts-save-error")).toHaveTextContent(
      "changed elsewhere",
    );
    await waitFor(() => expect(load).toHaveBeenCalledTimes(2));
  });

  it("warns for tiny move thresholds and not for sane ones", async () => {
    renderSection({ load: vi.fn(async () => response([])) });
    await screen.findByTestId("index-alerts-empty");

    expect(screen.getByTestId("index-alerts-tiny-warning")).toBeInTheDocument();
    expect(screen.getByTestId("index-alerts-help")).toHaveTextContent(
      "Notify when any NIFTY 50 stock moves ≥ 0.02% in 5 minutes.",
    );

    await fireEvent.input(screen.getByTestId("index-alerts-threshold-input"), {
      target: { value: "0.5" },
    });
    expect(screen.queryByTestId("index-alerts-tiny-warning")).not.toBeInTheDocument();
    expect(screen.getByTestId("index-alerts-help")).toHaveTextContent("≥ 0.5%");
  });
});

describe("index alert helpers", () => {
  it("rejects duplicates and out-of-range thresholds", () => {
    expect(
      validateIndexAlertDraft(
        { index: "NIFTY", kind: "constituent_move", level: "", thresholdPct: 0.5, direction: "any" },
        [moveAlert()],
      ),
    ).toMatch(/identical/);
    expect(
      validateIndexAlertDraft({
        index: "NIFTY",
        kind: "constituent_move",
        level: "",
        thresholdPct: 51,
        direction: "any",
      }),
    ).toMatch(/at most 50/);
    expect(
      validateIndexAlertDraft({
        index: "NIFTY",
        kind: "level",
        level: 24500.5,
        thresholdPct: "",
        direction: "above",
      }),
    ).toBeNull();
  });

  it("builds kind-appropriate items", () => {
    expect(
      indexAlertDraftToItem(
        { index: "NIFTY", kind: "constituent_move", level: "", thresholdPct: 0.4, direction: "down" },
        "fixed-id",
      ),
    ).toMatchObject({
      id: "fixed-id",
      kind: "constituent_move",
      direction: "down",
      threshold_pct: 0.4,
      window_min: 5,
    });
    expect(
      indexAlertDraftToItem(
        { index: "BANKNIFTY", kind: "level", level: 52000, thresholdPct: "", direction: "below" },
        "fixed-id",
      ),
    ).toMatchObject({ id: "fixed-id", kind: "level", level: 52000, direction: "below" });
  });

  it("describes level and move rules", () => {
    expect(describeIndexAlert(levelAlert({ direction: "below" }))).toBe("crosses below 24,500.5");
    expect(describeIndexAlert(moveAlert({ direction: "down", threshold_pct: 1 }))).toBe(
      "any stock moves down ≥ 1% in 5 min",
    );
  });
});
