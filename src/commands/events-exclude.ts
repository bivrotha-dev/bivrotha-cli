import { type Args, has, str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

/** What an event can be kept out of (MK-104); the API refuses anything else. */
export const EXCLUDE_FROM = [
  "popularity",
  "co_purchase",
  "reputation",
  "lookalike_outcomes",
  "predictions",
];

const USE = `bivrotha events exclude <eventId> --from popularity,reputation
bivrotha events exclude <eventId> --clear
bivrotha events exclude --subject <s> [--since <iso> --until <iso>] [--name <event>] [--property <id>] --from <list> [--dry-run]
  Keeps stored events out of aggregates after the fact (PATCH /events). --from names them, one of
  ${EXCLUDE_FROM.join(", ")}; --clear puts the events back. The event stays stored, in revenue and
  in the person's own history. Popularity stops counting it at once; counters are rebuilt;
  lookalike outcomes and predictions follow at their next nightly run.
  A selector (--subject, or --since with --until) changes up to 10000 events; --dry-run counts them.`;

/** The `--from` list of `events exclude`: aggregate names, or empty with --clear. */
export function excludeList(a: Args): string[] {
  const from = str(a, "--from");
  if (has(a, "--clear")) {
    if (from) throw usage("--clear and --from exclude each other");
    return [];
  }
  if (!from) throw usage(USE);
  const names = from
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const bad = names.find((n) => !EXCLUDE_FROM.includes(n));
  if (bad || !names.length)
    throw usage(`--from: ${bad ?? ""} is not an aggregate; one of ${EXCLUDE_FROM.join(", ")}`);
  return [...new Set(names)];
}

/** Query of the bulk form: flags -> PATCH /events selector (the time range is --since/--until here). */
export function excludeQuery(a: Args, property?: string): Record<string, string> {
  const pairs: [string, string | undefined][] = [
    ["subject", str(a, "--subject")],
    ["from", str(a, "--since")],
    ["to", str(a, "--until")],
    ["eventName", str(a, "--name")],
    ["propertyId", str(a, "--property") ?? property],
    ["dryRun", has(a, "--dry-run") ? "1" : undefined],
  ];
  return Object.fromEntries(pairs.filter((p): p is [string, string] => !!p[1]));
}

/**
 * `events exclude <eventId> --from a,b` on the management API (PATCH /events/{id}), or the bulk
 * form with a selector (PATCH /events). Not a command of its own: `events` (events.ts) passes the
 * sub-command here.
 */
export function excludeEvents(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const excludeFrom = excludeList(a);
  const id = a.pos[2];
  if (id) return c.mgmt("PATCH", `events/${encodeURIComponent(id)}`, { body: { excludeFrom } });
  const query = excludeQuery(a, c.ctx.property);
  if (!query.subject && !(query.from && query.to)) throw usage(USE);
  return c.mgmt("PATCH", "events", { query, body: { excludeFrom } });
}
