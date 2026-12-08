// Odometer model (pure): a formatted number as cells; digit cells roll, everything else is static text.
// The component (components/ui/Odometer.tsx) keys cells from the right so the units column stays the same element
// when the string grows by a digit.
export interface OdoCell {
  /** Position from the right end of the string (stable key). */
  key: number;
  ch: string;
  /** 0-9 for a rolling column, null for a static character ($ , . % − + space letters). */
  digit: number | null;
}

export function odoCells(text: string): OdoCell[] {
  const chars = [...text];
  return chars.map((ch, i) => ({ key: chars.length - 1 - i, ch, digit: ch >= "0" && ch <= "9" ? Number(ch) : null }));
}

/** True when `next` can roll from `prev` in place: same length, digits where digits were, same static characters. */
export function sameShape(prev: string, next: string): boolean {
  const a = odoCells(prev), b = odoCells(next);
  return a.length === b.length && a.every((c, i) => (c.digit === null ? b[i].digit === null && b[i].ch === c.ch : b[i].digit !== null));
}

/** Direction of a change for the 900 ms tint: 1 up, -1 down, 0 none / not comparable. */
export function tickDirection(prev: number | null | undefined, next: number | null | undefined): -1 | 0 | 1 {
  if (prev === null || prev === undefined || next === null || next === undefined) return 0;
  if (!Number.isFinite(prev) || !Number.isFinite(next) || prev === next) return 0;
  return next > prev ? 1 : -1;
}
