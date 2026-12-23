// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import { fetchPatternMatrix, makeProps, r, resetHarness, testHooks } from "./PatternsPage.mainHarness";
import { PatternsPage } from "./PatternsPage";

const { afterEach, beforeEach, describe, expect, test, cleanup, fireEvent, screen, waitFor } =
  testHooks;

describe("PatternsPage scan 429 gate", () => {
  beforeEach(() => {
    resetHarness();
    fetchPatternMatrix.mockResolvedValue({ rows: [], timeframes: ["1D"] });
  });
  afterEach(() => cleanup());

  test("Scan again stays disabled until the scan 429's Retry-After elapses", async () => {
    const props = makeProps({ scanRetryAfterMs: 60 });
    r(() => <PatternsPage {...props} />);

    const scan = screen.getByTestId("patterns-scan-again");
    expect(scan).toBeDisabled();
    fireEvent.click(scan);
    expect(props.scan).not.toHaveBeenCalled();

    await waitFor(() => expect(scan).not.toBeDisabled(), { timeout: 1500 });
  });
});
