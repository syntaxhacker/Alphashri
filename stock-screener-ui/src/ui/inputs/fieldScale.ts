import type { TypeRole } from "../typography";

/**
 * One control-height scale for every boxed field in the kit:
 * xs 24 · sm 30 · md 34 · lg 38 (xl 42 is the legacy compatibility step).
 *
 * Text, number, password, select and multi-select all read this table, so a
 * row that mixes them lines up by construction instead of by matching copies.
 */
export interface FieldBox {
  h: number;
  fontRole: TypeRole;
  padY: number;
  padX: number;
}

export const FIELD_BOX: Record<string, FieldBox> = {
  xs: { h: 24, fontRole: "micro", padY: 4, padX: 8 },
  sm: { h: 30, fontRole: "body", padY: 7, padX: 10 },
  md: { h: 34, fontRole: "body", padY: 9, padX: 10 },
  lg: { h: 38, fontRole: "label", padY: 11, padX: 12 },
  xl: { h: 42, fontRole: "title", padY: 13, padX: 12 },
};

export function fieldBox(size?: string | number): FieldBox {
  return FIELD_BOX[String(size)] ?? FIELD_BOX.md;
}

/** Height for composite fields (selects) that box their own root. */
export function fieldHeight(size?: string | number): string {
  return `${fieldBox(size).h}px`;
}
