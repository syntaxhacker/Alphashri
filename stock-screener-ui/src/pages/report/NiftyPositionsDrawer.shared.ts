/** Shared by the toolbar trigger and its lazily loaded drawer body. */
import * as palette from "@/ui/palette";

export function toneFor(value: number | null): string {
  if (value === null || !Number.isFinite(value) || value === 0) return palette.TEXT_MUTED;
  return value > 0 ? palette.POSITIVE : palette.NEGATIVE;
}
