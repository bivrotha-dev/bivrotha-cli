import { str, usage } from "../args.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha consent sensitive-terms [--list-version <n>]
bivrotha consent sensitive-terms check [--event <name>] [--locale de-AT] (--data '{"title":"Kids bike"}' | --file attrs.json)
  list: the term list the event scanner uses, with its version, the languages each term applies to
    and its strength (strong holds an event back; ambiguous keeps it and blocks inference).
  check: for a payload of attributes, every finding with the matched term, where it matched
    (key or value) and what ingest would do. The event's item fields (subjectMatter) apply.`;

/**
 * `consent sensitive-terms [check]` (CS-59, CS-Q15): GET /consent/sensitive-terms and
 * POST /events/sensitivity-check. Not a command of its own: `consent` (lookup.ts) passes the
 * sub-command here.
 */
export function sensitiveTerms(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const sub = a.pos[2];
  if (sub === undefined) {
    const v = str(a, "--list-version");
    return c.mgmt("GET", "consent/sensitive-terms", { query: v ? { version: v } : {} });
  }
  if (sub !== "check") throw usage(USE);
  const eventName = str(a, "--event");
  const locale = str(a, "--locale");
  return c.mgmt("POST", "events/sensitivity-check", {
    body: {
      ...(eventName ? { eventName } : {}),
      ...(locale ? { locale } : {}),
      attributes: readBody(a),
    },
  });
}
