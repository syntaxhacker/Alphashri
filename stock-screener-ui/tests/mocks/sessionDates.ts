/**
 * The frozen session date every evidence capture is taken as-of.
 *
 * Dates that merely coincide with this value but mean something else (an
 * option expiry, a collector gap boundary, a 52W event date) keep their own
 * literals at the call site — only session-key uses belong here.
 */
export const EVIDENCE_SESSION_DATE = "2026-11-20";
