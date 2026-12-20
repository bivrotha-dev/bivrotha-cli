import { CliError, EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha debug traces [--event NAME] [--outcome OUTCOME] [--stage STAGE] [--reason CODE]
                      [--request ID] [--event-id UUID] [--from TIME] [--to TIME] [--sort at|-at]
                      [--property ID] [--subject ID] [--limit N] [--cursor C]
  The live debugger's trace rows of the last 7 days (GET /debug/traces): every pipeline stage an
  event went through, with its outcome and reason. Filters combine; stage, outcome and reason each
  work alone and keep the events that have a row with it.
  --event       the event's name, e.g. order_paid
  --outcome     note, ok, duplicate, quarantined or dropped (--status is the same)
  --stage       edge, validate, policy, normalise, map, sensitivity, tokenise, transform,
                idempotency, identity, effects, audit, warning, quarantine, consent or profile
  --request     the X-Request-Id of the write that carried the events
  --from, --to  an ISO time or a date (00:00 UTC); from is inclusive, to is exclusive
  --sort        at (default: oldest first) or -at (newest first)
  --cursor      the nextCursor of the previous page
  Example: bivrotha debug traces --event order_paid --outcome dropped --from 2026-12-19 --sort -at`;

/** The query string of `debug traces`: each flag the API takes, under the API's name. */
export function tracesQuery(e: Env): Record<string, string> {
  const a = e.args;
  const property = str(a, "--property") ?? e.ctx().property;
  const map: [flag: string, param: string][] = [
    ["--event", "eventName"],
    ["--outcome", "outcome"],
    ["--status", "status"],
    ["--stage", "stage"],
    ["--reason", "reason"],
    ["--request", "requestId"],
    ["--event-id", "eventId"],
    ["--from", "from"],
    ["--to", "to"],
    ["--since", "since"],
    ["--sort", "sort"],
    ["--subject", "subject"],
    ["--cursor", "cursor"],
  ];
  const q: Record<string, string> = { limit: str(a, "--limit") ?? "100" };
  if (property) q.propertyId = property;
  for (const [flag, param] of map) {
    const v = str(a, flag);
    if (v !== undefined) q[param] = v;
  }
  return q;
}

/** `debug traces`: GET /debug/traces. Any other word after `debug` stays the management resource. */
function traces(e: Env): Promise<unknown> {
  const ctx = e.ctx();
  if (!ctx.org)
    throw new CliError("an organization is needed: --org or `bivrotha login`", EXIT.USAGE);
  if (e.args.pos.length > 2) throw usage(USE);
  return client(ctx, e.fetch).mgmt("GET", "debug/traces", { query: tracesQuery(e) });
}

export const command: Command = {
  names: ["debug"],
  when: (a) => a.pos[1] === "traces",
  run: traces,
  summary: "debug traces  the live debugger's rows, filtered by event, outcome, stage and time",
  help: { debug: USE },
  complete: { debug: ["traces"] },
};
