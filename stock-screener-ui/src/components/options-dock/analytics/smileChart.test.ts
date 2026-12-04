import { describe, expect, test } from "vitest";
import * as palette from "@/ui/palette";
import { buildSmileOption } from "./smileChart";
import type { SmilePoint } from "@/utils/optionsAnalyticsMath";

const point = (strike: number, iv: number, delta: number): SmilePoint => ({
  strike,
  iv,
  delta,
  moneyness: null as unknown as number,
});

describe("smile mark annotations", () => {
  test("co-located max-pain, ATM and leg marks never stack garbled captions", () => {
    const option = buildSmileOption({
      ce: [point(24000, 14, 0.5), point(24500, 16, 0.25)],
      pe: [point(23500, 15, -0.25), point(24000, 14, -0.5)],
      spot: 24000,
      legStrikes: [24000],
      pain: 24000,
      callWing: null,
      putWing: null,
      ink: palette.TEXT,
    }) as {
      series: Array<{ name?: string; markLine?: { label?: { show?: boolean }; data?: unknown[] } }>;
    };

    const marks = option.series.find((series) => series.name === "marks")!;
    expect(marks.markLine!.data).toHaveLength(3);
    expect(marks.markLine!.label!.show).toBe(false);
  });
});
