/**
 * `bivrotha migrate compare` (IN-64): the daily counts of an old tool against what Bivrotha accepted,
 * per event and day, with the cause of every gap that the counters of GET /usage can name. The cause
 * split is an estimate (aggregate counters, not a per-event audit): the raw numbers are always in the
 * result next to it.
 */

/** One event on one day, from the old tool's export or from GET /analytics/series. */
export interface Cell {
  event: string;
  day: string;
  count: number;
  uniques?: number | undefined;
}

/** The counters GET /usage keeps per event name over the window. */
export interface Counters {
  event: string;
  accepted: number;
  quarantined: number;
  droppedConsent: number;
  rejected: number;
  /** Events a transformation discarded on purpose (IN-57). */
  droppedByTransform?: number | undefined;
}

export type Cause =
  | "ok"
  | "consent"
  | "quarantine"
  | "rejected"
  | "dropped_by_transform"
  | "duplicates"
  | "missing_call_site"
  | "unmapped";

export interface Day {
  day: string;
  ours: number;
  theirs: number;
  /** ours / theirs; null when theirs is 0. */
  ratio: number | null;
}

export interface EventResult {
  event: string;
  days: Day[];
  ours: number;
  theirs: number;
  ratio: number | null;
  cause: Cause;
  /** True when the ratio is further from the baseline (the median over all days) than the tolerance. */
  outlier: boolean;
  /** Which side lacks the event, for cause `unmapped`. */
  absentOn?: "ours" | "theirs";
  /** The counters of /usage for this event, as they were (the estimate's raw numbers). */
  counters?: Omit<Counters, "event">;
  /** The command that finds the cause. */
  next?: string;
  /** With --uniques: the daily unique counts summed over the window. */
  uniques?: { ours: number; theirs: number; ratio: number | null };
}

export interface Split {
  /** Events the old tool counted that Bivrotha did not, by the counter that names them. */
  consent: number;
  quarantine: number;
  rejected: number;
  /** Dropped on purpose by a transformation (IN-57). */
  transform: number;
  /** No counter accounts for these. */
  unexplained: number;
  /** Events Bivrotha counted beyond the old tool's. */
  extra: number;
  /** The whole gap: events the old tool counted that Bivrotha did not (the first five add up to it). */
  gap: number;
}

export interface Comparison {
  events: EventResult[];
  split: Split;
  /** The median of ours/theirs over every day of every event. */
  baseline: number | null;
  tolerance: number;
  /** True when every event is within the tolerance or has a gap that consent explains. */
  ok: boolean;
  /** Events only Bivrotha has (not in the export): informational, they never fail the comparison. */
  oursOnly: { event: string; accepted: number }[];
}

export interface CompareInput {
  theirs: Cell[];
  ours: Cell[];
  usage?: Counters[];
  /** Old name -> Bivrotha name. */
  map?: Record<string, string>;
  tolerance?: number;
  /** First and last day (YYYY-MM-DD) of the window; the cells outside it are ignored. */
  start?: string | undefined;
  end?: string | undefined;
  uniques?: boolean;
}

const r4 = (n: number) => Math.round(n * 10_000) / 10_000;
const ratio = (ours: number, theirs: number) => (theirs > 0 ? r4(ours / theirs) : null);

export function median(xs: number[]): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

const inWindow = (d: string, a?: string, b?: string) => (!a || d >= a) && (!b || d <= b);

/** Sums cells of one event by day (a source may list a day twice). */
function byEvent(cells: Cell[], rename: (e: string) => string, a?: string, b?: string) {
  const out = new Map<string, Map<string, { count: number; uniques: number }>>();
  for (const c of cells) {
    const day = c.day.slice(0, 10);
    if (!inWindow(day, a, b)) continue;
    const ev = rename(c.event);
    const days = out.get(ev) ?? new Map();
    const cur = days.get(day) ?? { count: 0, uniques: 0 };
    cur.count += c.count;
    cur.uniques += c.uniques ?? 0;
    days.set(day, cur);
    out.set(ev, days);
  }
  return out;
}

/** The command that finds the cause (docs/migrate/verify.md). */
function nextFor(cause: Cause, event: string): string | undefined {
  switch (cause) {
    case "quarantine":
      return `bivrotha events tail --name ${event} --status quarantined`;
    case "rejected":
      return `bivrotha events counts --name ${event}   # and the edge API errors table lists every refusal`;
    case "missing_call_site":
      return `bivrotha events tail --name ${event}   # nothing arrives from the call site you missed; check the old tool's call sites`;
    case "duplicates":
      return `bivrotha events tail --name ${event}   # two code paths send it, or retries without a stable eventId`;
    case "unmapped":
      return `bivrotha migrate compare ... --map ${event}=<new_name>   # or send the event under its old name`;
    case "dropped_by_transform":
      return "bivrotha transformations list   # a transformation discards these on purpose";
    default:
      return undefined;
  }
}

/**
 * Compares the two sides. Per event: ratio = ours / theirs over the window. An event is `ok` when its
 * ratio is within `tolerance` of 1. Below that, the counters of /usage name the gap: the first of
 * consent, quarantine, rejected and transform that closes it to within the tolerance is the cause;
 * when none does alone, the largest counter is (when the counters together close it), else the gap
 * is `missing_call_site`. Above 1 + tolerance it is `duplicates`. An event only the old tool has is
 * `unmapped` (rename it with --map). The baseline is the median ratio over all days: an event far
 * from it is flagged as an outlier whatever its cause.
 */
export function compare(input: CompareInput): Comparison {
  const tolerance = input.tolerance ?? 0.05;
  const map = input.map ?? {};
  const theirs = byEvent(input.theirs, (e) => map[e] ?? e, input.start, input.end);
  const ours = byEvent(input.ours, (e) => e, input.start, input.end);
  const usage = new Map((input.usage ?? []).map((u) => [u.event, u]));

  const cells: number[] = [];
  const results: EventResult[] = [];
  for (const event of [...theirs.keys()].sort()) {
    const t = theirs.get(event) as Map<string, { count: number; uniques: number }>;
    const o = ours.get(event) ?? new Map<string, { count: number; uniques: number }>();
    const dayKeys = [...new Set([...t.keys(), ...o.keys()])].sort();
    const days: Day[] = dayKeys.map((day) => {
      const tc = t.get(day)?.count ?? 0;
      const oc = o.get(day)?.count ?? 0;
      const rt = ratio(oc, tc);
      if (rt !== null) cells.push(rt);
      return { day, ours: oc, theirs: tc, ratio: rt };
    });
    const totalT = days.reduce((n, d) => n + d.theirs, 0);
    const totalO = days.reduce((n, d) => n + d.ours, 0);
    const res: EventResult = {
      event,
      days,
      ours: totalO,
      theirs: totalT,
      ratio: ratio(totalO, totalT),
      cause: "ok",
      outlier: false,
    };
    const u = usage.get(event);
    if (u) {
      const { event: _e, ...c } = u;
      res.counters = c;
    }
    if (input.uniques) {
      const uo = [...o.values()].reduce((n, d) => n + d.uniques, 0);
      const ut = [...t.values()].reduce((n, d) => n + d.uniques, 0);
      res.uniques = { ours: uo, theirs: ut, ratio: ratio(uo, ut) };
    }
    res.cause = classify(res, u, tolerance);
    if (res.cause === "unmapped") res.absentOn = totalO === 0 && !u?.accepted ? "ours" : "theirs";
    const next = nextFor(res.cause, event);
    if (next) res.next = next;
    results.push(res);
  }

  const baseline = median(cells);
  for (const r of results)
    r.outlier = baseline !== null && r.ratio !== null && Math.abs(r.ratio - baseline) > tolerance;

  const split: Split = {
    consent: 0,
    quarantine: 0,
    rejected: 0,
    transform: 0,
    unexplained: 0,
    extra: 0,
    gap: 0,
  };
  for (const r of results) {
    const gap = r.theirs - r.ours;
    if (gap < 0) {
      split.extra -= gap;
      continue;
    }
    split.gap += gap;
    let left = gap;
    const take = (key: "consent" | "quarantine" | "rejected" | "transform", n: number) => {
      const k = Math.min(left, Math.max(0, n));
      split[key] += k;
      left -= k;
    };
    take("consent", r.counters?.droppedConsent ?? 0);
    take("quarantine", r.counters?.quarantined ?? 0);
    take("rejected", r.counters?.rejected ?? 0);
    take("transform", r.counters?.droppedByTransform ?? 0);
    split.unexplained += left;
  }

  const oursOnly = [...usage.values()]
    .filter((u) => u.accepted > 0 && !theirs.has(u.event))
    .map((u) => ({ event: u.event, accepted: u.accepted }))
    .sort((a, b) => (a.event < b.event ? -1 : 1));

  return {
    events: results,
    split,
    baseline,
    tolerance,
    ok: results.every((r) => r.cause === "ok" || r.cause === "consent"),
    oursOnly,
  };
}

function classify(r: EventResult, u: Counters | undefined, tol: number): Cause {
  if (r.theirs === 0) return r.ours > 0 ? "unmapped" : "ok";
  if (r.ours === 0 && !(u && u.accepted > 0)) {
    // nothing arrived under this name: a counter may still hold all of it
    const named = counterCause(r, u, tol);
    return named ?? "unmapped";
  }
  const q = r.ours / r.theirs;
  if (Math.abs(q - 1) <= tol) return "ok";
  if (q > 1) return "duplicates";
  return counterCause(r, u, tol) ?? "missing_call_site";
}

/** The counter that closes a gap, or null when none (or not all of them together) does. */
function counterCause(r: EventResult, u: Counters | undefined, tol: number): Cause | null {
  if (!u) return null;
  const parts: [Cause, number][] = [
    ["consent", u.droppedConsent],
    ["quarantine", u.quarantined],
    ["rejected", u.rejected],
    ["dropped_by_transform", u.droppedByTransform ?? 0],
  ];
  const closes = (n: number) => Math.abs((r.ours + n) / r.theirs - 1) <= tol;
  for (const [cause, n] of parts) if (n > 0 && closes(n)) return cause;
  const total = parts.reduce((n, [, x]) => n + x, 0);
  if (total > 0 && closes(total)) return [...parts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null; // together they close it: the largest names it
  return null;
}

/** The one line that sums the gap up, for the table output. Always carries the raw numbers. */
export function summaryLine(c: Comparison): string {
  const s = c.split;
  const pct = (n: number) => (s.gap > 0 ? ` (${Math.round((n / s.gap) * 100)}%)` : "");
  const parts = [
    `consent ${s.consent}${pct(s.consent)}`,
    `quarantine ${s.quarantine}${pct(s.quarantine)}`,
    `rejected ${s.rejected}${pct(s.rejected)}`,
    `dropped by transform ${s.transform}${pct(s.transform)}`,
    `unexplained ${s.unexplained}${pct(s.unexplained)}`,
  ];
  const extra = s.extra > 0 ? `; Bivrotha has ${s.extra} more than the old tool` : "";
  return `gap ${s.gap} events (an estimate from aggregate counters): ${parts.join(", ")}${extra}`;
}

/**
 * Reads the old tool's counts. `event,day,count[,uniques]` with a header row (names, case and a few
 * aliases ignored), or NDJSON / a JSON array of objects with those keys. `aliases` maps the columns
 * of a tool's native export (a preset of sdk/cli/src/import/vendors.ts).
 */
export function parseCounts(
  text: string,
  parseCsv: (t: string) => Record<string, string>[],
  aliases: Partial<Record<"event" | "day" | "count" | "uniques", string[]>> = {},
): Cell[] {
  const t = text.trim();
  let rows: Record<string, unknown>[];
  if (t.startsWith("[")) rows = JSON.parse(t) as Record<string, unknown>[];
  else if (t.startsWith("{"))
    rows = t
      .split(/\r?\n/)
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Record<string, unknown>);
  else rows = parseCsv(t);
  const names = {
    event: ["event", "event_name", "name", ...(aliases.event ?? [])],
    day: ["day", "date", "bucket", ...(aliases.day ?? [])],
    count: ["count", "total", "events", ...(aliases.count ?? [])],
    uniques: ["uniques", "unique_users", "users", ...(aliases.uniques ?? [])],
  };
  const pick = (r: Record<string, unknown>, k: keyof typeof names) => {
    const lower = Object.fromEntries(Object.entries(r).map(([a, v]) => [a.toLowerCase(), v]));
    for (const n of names[k]) if (lower[n] !== undefined && lower[n] !== "") return lower[n];
    return undefined;
  };
  const cells: Cell[] = [];
  rows.forEach((r, i) => {
    const event = String(pick(r, "event") ?? "");
    const day = String(pick(r, "day") ?? "").replace(/^(\d{4})(\d{2})(\d{2})$/, "$1-$2-$3");
    const count = Number(pick(r, "count"));
    const u = pick(r, "uniques");
    if (!event || !/^\d{4}-\d{2}-\d{2}/.test(day) || !Number.isFinite(count))
      throw new Error(`row ${i + 1}: needs event, a day (YYYY-MM-DD) and a count`);
    cells.push({
      event,
      day: day.slice(0, 10),
      count,
      ...(u !== undefined ? { uniques: Number(u) } : {}),
    });
  });
  return cells;
}
