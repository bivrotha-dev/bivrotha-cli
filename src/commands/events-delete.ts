import { readFileSync } from "node:fs";
import { type Args, has, str, usage } from "../args.ts";
import type { client } from "../http.ts";
import type { Env } from "./env.ts";

type Client = ReturnType<typeof client>;

/** The most event ids one call names (the API's limit). */
const MAX_IDS = 1000;

export const DELETE_USAGE =
  "bivrotha events delete --event-id <id> | --event-ids-file <file> | --subject <s> | --from <iso> --to <iso> | --import-id <id> | --order-id <id> | --attr k=v " +
  "[--name <event>] [--source <name>] [--source-id <id>] [--property <id>] [--dry-run] [--async] [--confirm=<n>] [--approval=<id>] [--permanent] [--via-edge]";

/** `--attr k=v` (repeatable) as {k: v}; at most 5 (the API's limit). */
export function attrOf(a: Args): Record<string, string> {
  const out: Record<string, string> = {};
  for (const spec of a.all.get("--attr") ?? []) {
    const i = spec.indexOf("=");
    if (i < 1) throw usage("--attr name=value, e.g. --attr coupon=SPRING");
    out[spec.slice(0, i)] = spec.slice(i + 1);
  }
  if (Object.keys(out).length > 5) throw usage("--attr is given at most 5 times");
  return out;
}

/** The ids of `--event-ids-file` (one per line, `#` comments allowed) and `--event-id`. */
export function eventIdsOf(a: Args): string[] {
  const file = str(a, "--event-ids-file");
  const ids = file
    ? readFileSync(file, "utf8")
        .split(/\r?\n/)
        .map((l) => l.replace(/#.*$/, "").trim())
        .filter(Boolean)
    : [];
  if (ids.length > MAX_IDS)
    throw usage(`--event-ids-file holds ${ids.length} ids; one call takes at most ${MAX_IDS}`);
  return ids;
}

/**
 * Edge mode: `--via-edge`, or no management token but a property secret (the order service's case).
 * (`--edge <url>` is the edge's address, not a switch.)
 */
export const useEdge = (a: Args, c: Client): boolean =>
  has(a, "--via-edge") || (!c.ctx.token && !!c.ctx.apiKey && !!c.ctx.property);

/** `events delete --via-edge`: DELETE /v1/events/{id}, or POST /v1/events/delete for ids and an order. */
async function deleteViaEdge(a: Args, c: Client): Promise<unknown> {
  const dryRun = has(a, "--dry-run");
  const eventId = str(a, "--event-id") ?? a.pos[2];
  const ids = eventIdsOf(a);
  const orderId = str(a, "--order-id");
  if ([eventId, ids.length ? ids : undefined, orderId].filter(Boolean).length !== 1)
    throw usage(
      "bivrotha events delete --via-edge <eventId> | --event-ids-file <file> | --order-id <id> [--dry-run]\n" +
        "  The edge deletes by id or order only (scope events:correct); selectors by time, person or import need the management API.",
    );
  if (eventId)
    return c.edge("DELETE", `v1/events/${encodeURIComponent(eventId)}`, {
      query: dryRun ? { dryRun: "1" } : {},
    });
  return c.edge("POST", "v1/events/delete", {
    body: { ...(orderId ? { orderId } : { eventIds: ids }), ...(dryRun ? { dryRun: true } : {}) },
  });
}

/**
 * `events delete`: DELETE /events (EV-10) for a selector a URL carries; POST /events/delete (EV-102)
 * for a list of ids, `--attr` filters or `--async` (a job: follow it with `bivrotha jobs get <id>`).
 * CS-73: a delete by range (at most 31 days) is counted first and sent with that count as confirm;
 * --approval=<id> carries the approved request when the org requires a second approver.
 */
export async function eventsDelete(
  e: Env,
  c: Client,
  deleteQuery: (a: Args, property?: string) => Record<string, string>,
): Promise<unknown> {
  const a = e.args;
  if (useEdge(a, c)) return deleteViaEdge(a, c);
  const q = deleteQuery(a, c.ctx.property);
  const ids = eventIdsOf(a);
  const attr = attrOf(a);
  const named = !!(q.eventId || q.subject || q.importId || q.orderId || ids.length);
  const range = !!(q.from && q.to);
  if (!named && !range && !Object.keys(attr).length) throw usage(DELETE_USAGE);
  if ((q.source || q.sourceId) && !named && !range && !Object.keys(attr).length)
    throw usage(
      "--source and --source-id need --from and --to, --subject, --import-id or --order-id",
    );
  if (Object.keys(attr).length && !q.subject && !range && !q.importId)
    throw usage("--attr needs a narrowing filter: --from and --to, --subject or --import-id");
  const approval = str(a, "--approval");
  const headers = approval ? { headers: { "x-config-approval": approval } } : {};
  const isRange = range && !named;
  const body = ids.length > 0 || Object.keys(attr).length > 0 || has(a, "--async");
  if (isRange && !q.dryRun && !q.confirm) {
    const dry = (await c.mgmt(body ? "POST" : "DELETE", body ? "events/delete" : "events", {
      ...(body
        ? { body: selectorBody(q, ids, attr, { dryRun: true }) }
        : { query: { ...q, dryRun: "1" } }),
    })) as { matched?: number };
    e.io.err(`${dry.matched ?? 0} events match; deleting them\n`);
    q.confirm = String(dry.matched ?? 0);
  }
  if (!body) return c.mgmt("DELETE", "events", { query: q, ...headers });
  const out = await c.mgmt("POST", "events/delete", {
    body: selectorBody(q, ids, attr, {
      ...(q.dryRun ? { dryRun: true } : {}),
      ...(has(a, "--async") ? { async: true } : {}),
      ...(q.confirm ? { confirm: Number(q.confirm) } : {}),
      ...(q.permanent ? { permanent: true } : {}),
    }),
    ...headers,
  });
  const job = out as { jobId?: string } | null;
  if (job?.jobId) e.io.err(`queued; follow it with: bivrotha jobs get ${job.jobId}\n`);
  return out;
}

/** The POST /events/delete body for the flags: the selector keys of the query, ids, attr and `extra`. */
function selectorBody(
  q: Record<string, string>,
  ids: string[],
  attr: Record<string, string>,
  extra: Record<string, unknown>,
): Record<string, unknown> {
  const { dryRun: _d, confirm: _c, permanent: _p, async: _a, ...sel } = q;
  return {
    ...sel,
    ...(ids.length ? { eventIds: ids } : {}),
    ...(Object.keys(attr).length ? { attr } : {}),
    ...extra,
  };
}
