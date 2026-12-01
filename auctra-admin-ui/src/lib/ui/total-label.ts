/** Search totals stop counting at 10,000 (`totalCapped`); show those as "10,000+". */
export function totalLabel(total: number, capped?: boolean): string {
  return capped ? `${total.toLocaleString("en-IN")}+` : String(total);
}

/** Tab or badge label for a list response, or undefined when it failed to load. */
export function totalLabelOf(
  result: { ok: true; data: { total?: number; totalCapped?: boolean } } | { ok: false } | null | undefined,
): string | undefined {
  if (!result?.ok || result.data.total == null) return undefined;
  return totalLabel(result.data.total, result.data.totalCapped);
}
