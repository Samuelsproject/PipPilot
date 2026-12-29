export const MAX_QUOTE_CLOCK_SKEW_MS = 30_000;

/**
 * Return the age used for freshness checks. A small provider clock lead is
 * accepted as age zero; invalid timestamps and excessive future skew fail
 * closed with null.
 */
export function getFreshQuoteAgeMs(now: number, timestamp: number): number | null {
  if (!Number.isFinite(timestamp)) return null;
  const ageMs = now - timestamp;
  if (ageMs < -MAX_QUOTE_CLOCK_SKEW_MS) return null;
  return Math.max(0, ageMs);
}
