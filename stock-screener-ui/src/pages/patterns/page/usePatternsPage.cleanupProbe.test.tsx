// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before the hook loads.
import { fetchPatternImages, makeProps, r, resetHarness, testHooks } from "../PatternsPage.mainHarness";
import { __resetFullscreenChartCacheForTests } from "../patternsFullscreen";
import { usePatternsPage, type PatternsPageModel } from "./usePatternsPage";

const { afterEach, beforeEach, describe, expect, test, cleanup } = testHooks;

let model!: PatternsPageModel;

function HookHarness(props: ReturnType<typeof makeProps>) {
  model = usePatternsPage(props);
  return <div data-active="true" />;
}

/**
 * The pattern-image fetch effect used to `return () => { active = false }`.
 * Solid ignores an effect's return value, so `active` stayed true after the
 * effect re-ran or the page unmounted and a late response still wrote into the
 * signal. onCleanup makes the teardown run; these probes count stale writes.
 */
describe("usePatternsPage cleanup lifecycle", () => {
  beforeEach(() => {
    resetHarness();
    __resetFullscreenChartCacheForTests();
  });
  afterEach(() => {
    cleanup();
  });

  function deferredFetch(): (value: Record<string, string>) => void {
    let resolveFetch!: (value: Record<string, string>) => void;
    fetchPatternImages.mockImplementationOnce(
      () => new Promise<Record<string, string>>((resolve) => (resolveFetch = resolve)),
    );
    return (value) => resolveFetch(value);
  }

  async function flushMicrotasks(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
  }

  test("closing the filter panel discards the in-flight image fetch", async () => {
    const resolveFetch = deferredFetch();
    r(() => <HookHarness {...makeProps()} />);

    model.setFiltersOpen(true);
    expect(fetchPatternImages).toHaveBeenCalledTimes(1);

    model.setFiltersOpen(false);
    resolveFetch({ late: "/late-pattern.png" });
    await flushMicrotasks();

    expect(model.patternImages()).toEqual({});
  });

  test("unmounting the page discards the in-flight image fetch", async () => {
    const resolveFetch = deferredFetch();
    const { unmount } = r(() => <HookHarness {...makeProps()} />);

    model.setFiltersOpen(true);
    expect(fetchPatternImages).toHaveBeenCalledTimes(1);

    unmount();
    resolveFetch({ late: "/late-pattern.png" });
    await flushMicrotasks();

    expect(model.patternImages()).toEqual({});
  });

  test("a completed fetch still populates images while the panel stays open", async () => {
    fetchPatternImages.mockResolvedValueOnce({ falling_wedge: "/api/chart-patterns/image/falling_wedge" });
    r(() => <HookHarness {...makeProps()} />);

    model.setFiltersOpen(true);
    await flushMicrotasks();

    expect(model.patternImages()).toEqual({
      falling_wedge: "/api/chart-patterns/image/falling_wedge",
    });
  });
});
