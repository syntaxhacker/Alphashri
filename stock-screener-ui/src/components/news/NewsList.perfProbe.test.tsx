// @vitest-environment happy-dom
/**
 * PERF PROBE (lane 34): render cost of the news feed on a stream tick.
 *
 * The news WebSocket re-parses its payload, so a batch arrives as fresh
 * objects; `mergeNews` prepends new ids and the grouping hook rebuilds every
 * source bucket. This probe drives the real NewsList + useNewsSourceGroups from
 * a signal (the same accessor shape the WS store exposes), seeds 60 items over
 * 6 sources, and counts real DOM commits (MutationObserver records) per update.
 *
 * Counts are pinned at the bottom of the file.
 */
import { describe, it, expect, afterEach } from "vitest";
import { render, cleanup } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { NewsList } from "./NewsList";
import { useNewsSourceGroups } from "./useNewsSourceGroups";
import type { NewsItem } from "./news-types";

const SOURCES = ["Reuters", "Bloomberg", "Mint", "Moneycontrol", "ET Markets", "Business Standard"];

function makeItem(i: number, overrides: Partial<NewsItem> = {}): NewsItem {
  return {
    id: `id-${i}`,
    headline: `Headline ${i} for a seeded market story`,
    description: `Description body ${i}. Second sentence with detail.`,
    source: SOURCES[i % SOURCES.length],
    sourceUrl: `https://example.com/${i}`,
    publishedAt: new Date(Date.UTC(2026, 11, 23, 10, 0) - i * 60_000).toISOString(),
    fetchedAt: new Date(Date.UTC(2026, 11, 23, 10, 0)).toISOString(),
    sentiment: (["BULLISH", "BEARISH", "NEUTRAL"] as const)[i % 3],
    impact_score: (i % 9) + 1,
    symbols: [],
    ...overrides,
  };
}

const makeItems = (n: number): NewsItem[] => Array.from({ length: n }, (_, i) => makeItem(i + 1));

interface PhaseStats {
  records: number;
  /** Rows mounted by a childList record (subtree contains a news-list-item). */
  rowsMounted: number;
  /** Rows unmounted by a childList record. */
  rowsUnmounted: number;
  /** childList/characterData records landing inside an existing row. */
  rowRecords: number;
  attrRecords: number;
  textRecords: number;
}

function isRowElement(node: Node): boolean {
  return (
    node instanceof Element &&
    (node.matches('[data-testid="news-list-item"]') ||
      node.querySelector('[data-testid="news-list-item"]') !== null)
  );
}

function countRows(nodes: NodeList): number {
  let count = 0;
  for (const node of nodes) if (isRowElement(node)) count += 1;
  return count;
}

function startObserver(root: HTMLElement) {
  const records: MutationRecord[] = [];
  const observer = new MutationObserver((batch) => records.push(...batch));
  observer.observe(root, { childList: true, subtree: true, attributes: true, characterData: true });
  return {
    async stop(): Promise<PhaseStats> {
      await Promise.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
      observer.disconnect();
      let rowsMounted = 0;
      let rowsUnmounted = 0;
      let rowRecords = 0;
      let attrRecords = 0;
      let textRecords = 0;
      for (const record of records) {
        if (record.type === "attributes") attrRecords += 1;
        if (record.type === "characterData") textRecords += 1;
        if (record.type === "childList") {
          rowsMounted += countRows(record.addedNodes);
          rowsUnmounted += countRows(record.removedNodes);
        }
        const target = record.target;
        const element = target instanceof Element ? target : target.parentElement;
        if (element?.closest('[data-testid="news-list-item"]')) {
          if (record.type === "childList" || record.type === "characterData") rowRecords += 1;
        }
      }
      const total = records.length;
      records.length = 0;
      return { records: total, rowsMounted, rowsUnmounted, rowRecords, attrRecords, textRecords };
    },
  };
}

function NewsFeedHarness(props: { items: () => NewsItem[] }) {
  const groups = useNewsSourceGroups({ newsItems: props.items, autoExpandCount: 999 });
  return (
    <NewsList
      loading={false}
      error={null}
      selectedSource="all"
      selectedSourceName="all"
      sourceData={[{ value: "all", label: "All Sources" }]}
      selectedArticle={null}
      onSourceChange={() => {}}
      onRefresh={() => {}}
      onArticleClick={() => {}}
      groupedNewsItems={groups.groupedNewsItems()}
      sourceNames={groups.sourceNames()}
      expandedSources={groups.expandedSources()}
      toggleSourceExpanded={groups.toggleSourceExpanded}
    />
  );
}

describe("PERF PROBE — news feed under stream updates", () => {
  afterEach(() => cleanup());

  it("counts DOM writes per stream update", async () => {
    const [items, setItems] = createSignal<NewsItem[]>(makeItems(60));
    const result = render(() => (
      <UIProvider>
        <NewsFeedHarness items={items} />
      </UIProvider>
    ));
    await Promise.resolve();

    const rows = () => result.container.querySelectorAll('[data-testid="news-list-item"]');
    expect(rows().length).toBe(60);

    // 1) one new item in an existing source, prepended like mergeNews does
    const observer1 = startObserver(result.container);
    const fresh = makeItem(1000, { source: "Reuters" });
    setItems((prev) => [fresh, ...prev]);
    const oneNew = await observer1.stop();
    expect(rows().length).toBe(61);
    expect(result.container.textContent).toContain(fresh.headline);

    // 2) one edited item (same id, changed headline) delivered as a replaced object
    const observer2 = startObserver(result.container);
    const edited = makeItem(5, { headline: "Headline 5 EDITED", impact_score: 42 });
    setItems((prev) => prev.map((item) => (item.id === edited.id ? edited : item)));
    const oneEdited = await observer2.stop();
    expect(result.container.textContent).toContain("Headline 5 EDITED");

    // 3) re-sent identical batch: fresh object identities, identical content
    const observer3 = startObserver(result.container);
    setItems((prev) => prev.map((item) => ({ ...item })));
    const identicalResend = await observer3.stop();
    expect(rows().length).toBe(61);

    console.log(
      "[PERF news-feed]",
      JSON.stringify({ oneNew, oneEdited, identicalResend }),
    );

    // Pinned: a new story mounts exactly one row.
    expect(oneNew.records).toBe(17);
    expect(oneNew.rowsMounted).toBe(1);
    expect(oneNew.rowsUnmounted).toBe(0);
    // Pinned: a genuinely edited story rebuilds exactly that row.
    expect(oneEdited.records).toBe(2);
    expect(oneEdited.rowsMounted).toBe(1);
    expect(oneEdited.rowsUnmounted).toBe(1);
    // Pinned: a content-identical re-send writes nothing to the DOM
    // (before reconciliation: 122 records, 61 rows mounted + 61 unmounted).
    expect(identicalResend.records).toBe(0);
    expect(identicalResend.rowsMounted).toBe(0);
    expect(identicalResend.rowsUnmounted).toBe(0);
  });
});
