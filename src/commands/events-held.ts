import { type Args, has, str, usage } from "../args.ts";
import { client } from "../http.ts";
import { outputMode } from "../output.ts";
import type { Env } from "./env.ts";

const FILTER_FLAGS = `[--state quarantined|failed] [--reason r] [--name e] [--source s] [--from t] [--to t] [--property id]`;

export const HELD_USE = `bivrotha events held ${FILTER_FLAGS} [--limit n] [--cursor c] [--all] [--counts]
  Lists the events that were held back instead of stored: quarantined by the edge (policy, bot) or
  the engine (schema), and dead letters. --reason is a prefix: policy: or schema:unknown_schema.
  --counts prints only the counts by state and reason.`;

export const REPLAY_USE = `bivrotha events replay (<eventId>... | --ids a,b | ${FILTER_FLAGS}) [--dry-run] [--include-bot]
  Releases held events: the edge checks policy holds again with the property's current policy and
  the engine takes schema holds and dead letters again. Register the schema first, dry-run, then
  release. Bot holds stay held without --include-bot. --all is every dead letter.`;

export const DISCARD_USE = `bivrotha events discard (<eventId>... | --ids a,b | ${FILTER_FLAGS}) [--dry-run]
  Deletes held events for good; their fate reads 404 afterwards.`;

/** The held-event filter of the flags, as the API's query names (and the body's filter keys). */
export function heldFilter(a: Args, property?: string): Record<string, string> {
  const pairs: [string, string | undefined][] = [
    ["propertyId", str(a, "--property") ?? property],
    ["state", str(a, "--state")],
    ["reason", str(a, "--reason")],
    ["eventName", str(a, "--name")],
    ["source", str(a, "--source")],
    ["from", str(a, "--from")],
    ["to", str(a, "--to")],
  ];
  return Object.fromEntries(pairs.filter((p): p is [string, string] => !!p[1]));
}

/** Query of `events held`: the filter plus the page. */
export function heldQuery(a: Args, property?: string): Record<string, string> {
  const pairs: [string, string | undefined][] = [
    ["limit", str(a, "--limit")],
    ["cursor", str(a, "--cursor")],
  ];
  return {
    ...heldFilter(a, property),
    ...Object.fromEntries(pairs.filter((p): p is [string, string] => !!p[1])),
  };
}

/** Event ids named as `--ids a,b` and as arguments after the sub-command. */
export function heldIds(a: Args): string[] {
  const ids = (str(a, "--ids") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return [...new Set([...ids, ...a.pos.slice(2)])];
}

/**
 * What a replay or discard names: `{ids}` or `{filter}`, exactly one. With no ids the filter flags
 * are the selector, and at least one is needed (`--all` on replay means every dead letter).
 */
export function heldSelector(a: Args, use: string, property?: string) {
  const ids = heldIds(a);
  const filter = heldFilter(a, property);
  if (has(a, "--all")) filter.state = filter.state ?? "failed";
  const named = Object.keys(filter).filter((k) => !(k === "propertyId" && !str(a, "--property")));
  if (ids.length && named.length) throw usage(`name events by id or by filter, not both\n${use}`);
  if (!ids.length && !named.length) throw usage(use);
  return ids.length ? { ids } : { filter };
}

const row = (i: Record<string, unknown>) => ({
  id: i.id,
  event: i.eventName,
  state: i.state,
  reason: i.reason,
  source: i.source ?? "",
  heldBy: i.heldBy,
  receivedAt: i.receivedAt,
  expiresAt: i.expiresAt,
});

type Page = {
  items?: Record<string, unknown>[];
  nextCursor?: string | null;
  counts?: { state: string; reason: string; count: number }[];
};

/** `events held`: GET /events with the list parameters (EV-37). */
export async function heldEvents(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const query = heldQuery(a, c.ctx.property);
  if (!query.limit && !query.cursor) query.limit = "100"; // any list parameter selects the typed list
  const items: Record<string, unknown>[] = [];
  let page: Page;
  for (;;) {
    page = (await c.mgmt("GET", "events", { query })) as Page;
    items.push(...(page.items ?? []));
    if (!has(a, "--all") || !page.nextCursor) break;
    query.cursor = page.nextCursor;
  }
  if (!has(a, "--all") && page.nextCursor)
    e.io.err(`more held events: bivrotha events held --cursor ${page.nextCursor}\n`);
  const table = outputMode(a) === "table";
  if (has(a, "--counts")) return table ? (page.counts ?? []) : { counts: page.counts ?? [] };
  return table
    ? items.map(row)
    : { items, nextCursor: page.nextCursor ?? null, counts: page.counts };
}

/**
 * `events replay` and `events discard`: POST /events/replay and /events/discard. --dry-run goes in
 * the body, not as the request-level ?dryRun=1: the edge's release cannot be rolled back, so the
 * server counts instead.
 */
export function heldAction(e: Env, kind: "replay" | "discard"): Promise<unknown> {
  const a = e.args;
  const ctx = { ...e.ctx(), dryRun: false };
  const sel = heldSelector(a, kind === "replay" ? REPLAY_USE : DISCARD_USE, ctx.property);
  return client(ctx, e.fetch).mgmt("POST", `events/${kind}`, {
    body: {
      ...sel,
      dryRun: has(a, "--dry-run"),
      ...(kind === "replay" ? { includeBot: has(a, "--include-bot") } : {}),
    },
  });
}
