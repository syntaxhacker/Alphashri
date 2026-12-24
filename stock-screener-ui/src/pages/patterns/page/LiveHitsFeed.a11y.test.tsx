// @vitest-environment happy-dom
/**
 * Accessibility gate for the live hits feed (LiveHitsFeed).
 *
 * axe-core is already in node_modules (a transitive dependency of
 * @storybook/addon-a11y) and runs through the same harness as
 * src/test/a11y-smoke.test.tsx. Animations are bypassed with the
 * `reducedMotion` prop so this file tests semantics and keyboard behaviour,
 * not Anime timelines (LiveHitsFeed.test.tsx owns those).
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test } from "vitest";
import { createSignal } from "solid-js";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import axe from "axe-core";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { LiveHitsFeed } from "./LiveHitsFeed";

const WCAG_TAGS = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"];

async function expectNoWcagViolations() {
  const result = await axe.run(document.body, { runOnly: { type: "tag", values: WCAG_TAGS } });
  const executed = [...result.passes, ...result.violations, ...result.incomplete];
  expect(executed.length).toBeGreaterThan(10);
  expect(
    result.violations.map((violation) => ({
      id: violation.id,
      impact: violation.impact,
      targets: violation.nodes.map((node) => node.target.join(" ")),
    })),
  ).toEqual([]);
}

let nextId = 1;
function hit(symbol: string, overrides: Partial<PatternHitDTO> = {}): PatternHitDTO {
  return {
    id: nextId++,
    symbol,
    name: null,
    timeframe: "5m",
    pattern_id: "bull_flag",
    pattern_name: "Bull Flag",
    family: "continuation",
    direction: "bullish",
    status: "confirmed",
    quality: null,
    confidence: 80,
    start_date: "2026-12-20",
    end_date: "2026-12-23",
    start_price: 100,
    end_price: 101,
    bars_ago: 3,
    volume_confirmed: true,
    trendlines: [],
    notes: "",
    ...overrides,
  } as PatternHitDTO;
}

describe("LiveHitsFeed accessibility", () => {
  afterEach(() => cleanup());

  test("axe: zero WCAG A/AA violations with the feed closed and a row expanded", async () => {
    render(() => <LiveHitsFeed hits={[hit("AAA"), hit("BBB")]} reducedMotion />);
    await expectNoWcagViolations();

    fireEvent.click(screen.getByTestId("live-hit-toggle-AAA"));
    expect(screen.getByTestId("live-hit-toggle-AAA")).toHaveAttribute("aria-expanded", "true");
    await expectNoWcagViolations();
  });

  test("Escape closes the expanded row; Enter/Space keep toggling", () => {
    render(() => <LiveHitsFeed hits={[hit("AAA")]} reducedMotion />);
    const toggle = screen.getByTestId("live-hit-toggle-AAA");

    fireEvent.keyDown(toggle, { key: "Enter" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(toggle, { key: "Escape" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");

    fireEvent.keyDown(toggle, { key: " " });
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    // Escape on a closed row is a no-op (never opens it).
    fireEvent.keyDown(toggle, { key: "Escape" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
  });

  test("Escape closes the only open row even when focus sits on another row's toggle", () => {
    render(() => <LiveHitsFeed hits={[hit("AAA"), hit("BBB")]} reducedMotion />);
    const first = screen.getByTestId("live-hit-toggle-AAA");
    const second = screen.getByTestId("live-hit-toggle-BBB");
    fireEvent.keyDown(first, { key: "Enter" });
    expect(first).toHaveAttribute("aria-expanded", "true");

    second.focus();
    fireEvent.keyDown(second, { key: "Escape" });
    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(second).toHaveFocus();
  });

  test("focus follows a re-created focused row, and moves to the next row when it drops", async () => {
    const first = hit("AAA");
    const second = hit("BBB");
    const [hits, setHits] = createSignal([first, second]);
    render(() => <LiveHitsFeed hits={hits()} reducedMotion />);
    const toggle = screen.getByTestId("live-hit-toggle-AAA");
    toggle.focus();
    fireEvent.keyDown(toggle, { key: "Enter" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");

    setHits([{ ...first, confidence: 91 }, second]);
    await waitFor(() => {
      const recreated = screen.getByTestId("live-hit-toggle-AAA");
      expect(recreated).not.toBe(toggle);
      expect(recreated).toHaveFocus();
      expect(recreated).toHaveAttribute("aria-expanded", "true");
    });

    setHits([second]);
    await waitFor(() => expect(screen.getByTestId("live-hit-toggle-BBB")).toHaveFocus());
  });

  test("new hits are announced through a polite live region, initial and equal polls stay silent", async () => {
    const first = hit("AAA");
    const [hits, setHits] = createSignal([first]);
    render(() => <LiveHitsFeed hits={hits()} reducedMotion />);

    const announcer = screen.getByTestId("live-hits-announcer");
    expect(announcer).toHaveAttribute("role", "status");
    expect(announcer).toHaveAttribute("aria-live", "polite");
    // The first paint must not announce its own content.
    expect(announcer).toHaveTextContent("");

    setHits([hit("BBB"), first]);
    await Promise.resolve();
    expect(announcer).toHaveTextContent("New hit: BBB Bull Flag 5m");

    // A poll that re-sends the same hits changes nothing.
    const before = announcer.textContent;
    setHits([{ ...hit("BBB") }, { ...first }]);
    await Promise.resolve();
    expect(announcer.textContent).toBe(before);
  });
});
