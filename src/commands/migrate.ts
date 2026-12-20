import { readFileSync } from "node:fs";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { COUNT_COLUMNS, parseCsv, VENDORS, type Vendor } from "../import/vendors.ts";
import {
  type Cell,
  type Comparison,
  type Counters,
  compare,
  parseCounts,
  summaryLine,
} from "../migrate/compare.ts";
import { outputMode, render } from "../output.ts";

const USAGE = `bivrotha migrate compare --counts <file.csv|ndjson|json> [--from <tool>] [--start YYYY-MM-DD --end YYYY-MM-DD] [--property <id>] [--map old_name=new_name ...] [--tolerance 0.05] [--uniques] [-o table|json|csv]
  Dual-write check (docs/migrate/verify.md): compares the old tool's daily counts per event with what
  Bivrotha accepted (GET /analytics/series), per event and day, and names the cause of each gap from
  the counters of GET /usage (consent, quarantine, rejected, dropped by a transformation, duplicates,
  a call site you missed, a name that differs). Exits 1 when an event is outside --tolerance (default
  0.05 of ratio 1) for a reason other than consent, so a CI job can gate the cutover.
  --counts is a neutral file, columns event,day,count[,uniques] (or the same keys as NDJSON / a JSON
  array); --from <tool> reads that tool's native export columns instead (${VENDORS.join(", ")}).
  --start and --end default to the first and last day of the file. --map renames an event of the old
  tool to its Bivrotha name. --uniques adds the daily unique counts. The cause split is an estimate
  from aggregate counters (they cover the last days up to now, not exactly your window): the raw
  counters are printed with it. Needs data.read.`;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const day = (flag: string, v: string | undefined) => {
  if (v !== undefined && !DAY.test(v)) throw usage(`${flag} is a day, YYYY-MM-DD\n${USAGE}`);
  return v;
};

interface SeriesAnswer {
  points?: { bucket: string; count: number; uniques: number | null }[];
}
interface UsageAnswer {
  rows?: (Omit<Counters, "event"> & { eventName: string | null })[];
}

/** Our daily counts of one event: the series points of the window, summed by day. */
async function ours(
  c: ReturnType<typeof client>,
  event: string,
  start: string,
  end: string,
  property: string | undefined,
): Promise<Cell[]> {
  const r = (await c.mgmt("GET", "analytics/series", {
    query: {
      event,
      grain: "day",
      from: start,
      to: end,
      ...(property ? { propertyId: property } : {}),
    },
  })) as SeriesAnswer;
  const byDay = new Map<string, Cell>();
  for (const p of r?.points ?? []) {
    const d = p.bucket.slice(0, 10);
    const cell = byDay.get(d) ?? { event, day: d, count: 0, uniques: 0 };
    cell.count += p.count;
    cell.uniques = (cell.uniques ?? 0) + (p.uniques ?? 0);
    byDay.set(d, cell);
  }
  return [...byDay.values()];
}

/** The /usage counters per event name, summed over properties, for the last `days` days. */
async function counters(
  c: ReturnType<typeof client>,
  start: string,
  property: string | undefined,
): Promise<Counters[]> {
  const days = Math.min(
    366,
    Math.max(1, Math.ceil((Date.now() - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1),
  );
  const r = (await c.mgmt("GET", "usage", {
    query: { days, ...(property ? { propertyId: property } : {}) },
  })) as UsageAnswer;
  const by = new Map<string, Counters>();
  for (const row of r?.rows ?? []) {
    if (!row.eventName) continue;
    const cur = by.get(row.eventName) ?? {
      event: row.eventName,
      accepted: 0,
      quarantined: 0,
      droppedConsent: 0,
      rejected: 0,
      droppedByTransform: 0,
    };
    cur.accepted += row.accepted ?? 0;
    cur.quarantined += row.quarantined ?? 0;
    cur.droppedConsent += row.droppedConsent ?? 0;
    cur.rejected += row.rejected ?? 0;
    cur.droppedByTransform = (cur.droppedByTransform ?? 0) + (row.droppedByTransform ?? 0);
    by.set(row.eventName, cur);
  }
  return [...by.values()];
}

const fmt = (n: number | null) => (n === null ? "-" : n.toFixed(3));

/** The rows of the table and CSV output: one per event and day. */
export function dayRows(c: Comparison) {
  return c.events.flatMap((ev) =>
    ev.days.map((d) => ({
      event: ev.event,
      day: d.day,
      ours: d.ours,
      theirs: d.theirs,
      ratio: fmt(d.ratio),
    })),
  );
}

/** The table output: the per-day ratios, the outliers with their cause and next command, the summary. */
export function table(c: Comparison, uniques: boolean): string {
  const lines = [render(dayRows(c), "table")];
  const bad = c.events.filter((x) => x.cause !== "ok" || x.outlier);
  if (bad.length) {
    lines.push(
      "",
      "Events to look at:",
      render(
        bad.map((x) => ({
          event: x.event,
          ours: x.ours,
          theirs: x.theirs,
          ratio: fmt(x.ratio),
          cause:
            x.cause +
            (x.outlier && x.cause === "ok"
              ? " (outlier)"
              : x.absentOn
                ? ` (not in ${x.absentOn === "ours" ? "Bivrotha" : "the old tool"})`
                : ""),
          next: x.next ?? "",
        })),
        "table",
      ),
    );
  }
  const counted = c.events.filter((x) => x.counters);
  if (counted.length)
    lines.push(
      "",
      "Counters of /usage (raw):",
      render(
        counted.map((x) => ({
          event: x.event,
          accepted: x.counters?.accepted ?? 0,
          quarantined: x.counters?.quarantined ?? 0,
          droppedConsent: x.counters?.droppedConsent ?? 0,
          rejected: x.counters?.rejected ?? 0,
          droppedByTransform: x.counters?.droppedByTransform ?? 0,
        })),
        "table",
      ),
    );
  if (uniques)
    lines.push(
      "",
      "People (daily uniques summed over the window):",
      render(
        c.events
          .filter((x) => x.uniques)
          .map((x) => ({
            event: x.event,
            ours: x.uniques?.ours ?? 0,
            theirs: x.uniques?.theirs ?? 0,
            ratio: fmt(x.uniques?.ratio ?? null),
          })),
        "table",
      ),
    );
  if (c.oursOnly.length)
    lines.push(
      "",
      `Only in Bivrotha (not in the old tool's file): ${c.oursOnly.map((o) => `${o.event} (${o.accepted})`).join(", ")}`,
    );
  lines.push(
    "",
    `baseline ratio ${fmt(c.baseline)} (median over all days), tolerance ${c.tolerance}`,
    summaryLine(c),
    c.ok ? "result: within tolerance" : "result: OUTSIDE tolerance (exit 1)",
  );
  return lines.join("\n");
}

async function compareCmd(e: Parameters<Command["run"]>[0]): Promise<number> {
  const a = e.args;
  const file = str(a, "--counts");
  if (!file) throw usage(USAGE);
  const from = str(a, "--from");
  if (from && !(VENDORS as readonly string[]).includes(from))
    throw usage(`--from ${VENDORS.join("|")}\n${USAGE}`);
  const tolerance = Number(str(a, "--tolerance") ?? "0.05");
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance >= 1)
    throw usage(`--tolerance is a number from 0 to 1 (0.05 = 5%)\n${USAGE}`);
  const map: Record<string, string> = {};
  for (const m of a.all.get("--map") ?? []) {
    const i = m.indexOf("=");
    if (i < 1 || i === m.length - 1) throw usage(`--map old_name=new_name\n${USAGE}`);
    map[m.slice(0, i)] = m.slice(i + 1);
  }
  let theirs: Cell[];
  try {
    theirs = parseCounts(
      readFileSync(file, "utf8"),
      parseCsv,
      from ? COUNT_COLUMNS[from as Vendor] : {},
    );
  } catch (err) {
    throw new CliError(`${file}: ${err instanceof Error ? err.message : err}`, EXIT.INVALID);
  }
  if (!theirs.length) throw new CliError(`${file}: no rows`, EXIT.INVALID);
  const days = theirs.map((c) => c.day).sort();
  const start = day("--start", str(a, "--start")) ?? (days[0] as string);
  const end = day("--end", str(a, "--end")) ?? (days[days.length - 1] as string);
  if (start > end) throw usage(`--start is after --end\n${USAGE}`);
  const property = str(a, "--property");
  const c = client(e.ctx(), e.fetch);
  const wanted = [...new Set(theirs.map((x) => map[x.event] ?? x.event))].sort();
  const series: Cell[] = [];
  for (let i = 0; i < wanted.length; i += 4)
    series.push(
      ...(
        await Promise.all(wanted.slice(i, i + 4).map((ev) => ours(c, ev, start, end, property)))
      ).flat(),
    );
  const usageRows = await counters(c, start, property);
  const uniques = has(a, "--uniques");
  const result = compare({
    theirs,
    ours: series,
    usage: usageRows,
    map,
    tolerance,
    start,
    end,
    uniques,
  });
  const mode = outputMode(a);
  if (mode === "table") e.io.out(`${table(result, uniques)}\n`);
  else if (mode === "csv") e.io.out(render(dayRows(result), "csv"));
  else e.io.out(render(result, mode));
  return result.ok ? EXIT.OK : EXIT.ERROR;
}

export const command: Command = {
  names: ["migrate"],
  summary:
    "`migrate compare --counts <file> [--from tool]`  old tool's daily counts vs Bivrotha; exit 1 outside tolerance",
  help: { migrate: USAGE, "migrate compare": USAGE },
  complete: { migrate: ["compare"] },
  run(e) {
    need(e.args, 1, USAGE);
    if (e.args.pos[1] !== "compare") throw usage(USAGE);
    return compareCmd(e);
  },
};
