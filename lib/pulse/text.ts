// Pulse number formats, shared by the server (reason line, Telegram ping) and the panel. Pure.
/** "$4.2M", "$310k", "$950". */
export function usdShort(n: number): string {
  const a = Math.abs(n);
  const s = a >= 999.5e6 ? `$${(a / 1e9).toFixed(1)}B` : a >= 999.5e3 ? `$${(a / 1e6).toFixed(1)}M` : a >= 999.5 ? `$${Math.round(a / 1e3)}k` : `$${Math.round(a)}`;
  return n < 0 ? `−${s}` : s;
}
/** "+6.1%", "−6.1%" (true minus sign). */
export function pctSigned(f: number, digits = 1): string {
  const s = Math.abs(f * 100).toFixed(digits);
  return `${Number(s) === 0 ? "" : f > 0 ? "+" : "−"}${s}%`;
}

