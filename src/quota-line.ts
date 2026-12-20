// OP-45: one line for a `429 quota_exceeded` body: what ran out, how much and until when.
// Returns undefined for any other body, so a caller falls back to its normal error text.

export function quotaLine(body: unknown): string | undefined {
  if (!body || typeof body !== "object") return undefined;
  const b = body as Record<string, unknown>;
  const e = (typeof b.error === "object" && b.error ? b.error : b) as Record<string, unknown>;
  if ((e.code ?? b.error) !== "quota_exceeded") return undefined;
  const meter = typeof e.meter === "string" && e.meter ? e.meter : "a meter";
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
  const limit = num(e.limit);
  const used = num(e.used) ?? limit;
  const of = limit !== undefined ? ` (${used} of ${limit})` : "";
  const until = typeof e.resetsAt === "string" && e.resetsAt ? `; resets ${e.resetsAt}` : "";
  const up = typeof e.upgradeUrl === "string" && e.upgradeUrl ? `; upgrade at ${e.upgradeUrl}` : "";
  return `quota used up for ${meter}${of}${until}${up}`;
}
