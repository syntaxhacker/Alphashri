/** Synced 52-week range used by chart reference lines. */
export interface Week52Range {
  symbol: string;
  high: number | null;
  low: number | null;
  close?: number | null;
  days_ago?: number | null;
}
