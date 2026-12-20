import * as palette from "@/ui/palette";

/**
 * Left-rail colour per paper-scan status, shared by the desktop scan table and
 * the narrow cards so the two views cannot drift apart.
 */
export const STATUS_BORDER_COLOR: Record<string, string> = {
  signal: palette.POSITIVE,
  watching: palette.WARNING,
  rejected: palette.NEGATIVE,
  skipped: palette.BORDER,
};

/** Unknown statuses fall back to the neutral skipped rail, never undefined. */
export function statusBorderColor(status: string | undefined): string {
  return (status && STATUS_BORDER_COLOR[status]) || STATUS_BORDER_COLOR.skipped;
}
