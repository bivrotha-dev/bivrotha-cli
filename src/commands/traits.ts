import { type Args, CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client, envelope } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";
import { actorOf, seqOf, sendNotes, sendQuery } from "./events.ts";

const USAGE = `bivrotha traits set <subject> [--data '{"plan":"pro","old":null}'] [--set-once k=v]...
    [--inc k=n]... [--append k=v[,v]]... [--remove k=v[,v]]... [--unset k]...
    [--purpose p] [--seq n] [--event-id id] [--actor-kind k [--actor-id id]] [--dry-run] [--wait]
  Writes customer traits of a person with a property secret (POST /v1/traits). <subject> is an
  account id (account:u1) or an anonymous id. --data holds plain values (null removes one); the
  operators are applied after them in the order set-once, inc, append, remove, unset, and one key
  may be named by one operator:
    --set-once k=v      set only when the trait has no value yet
    --inc k=n           add a number (a missing trait counts as 0)
    --append k=a,b      add values to a list, as a set (up to 100)
    --remove k=a,b      take values out of a list
    --unset k           remove the trait (the same as null)
  Values are JSON when they parse (3, true, "x"), else text. Each operator applies once per event
  id: send the same --event-id again and a retry does not count twice.`;

/** `k=v` as [key, value]; the value is JSON when it parses, else the text. */
export function pair(flag: string, s: string): [string, unknown] {
  const eq = s.indexOf("=");
  if (eq < 1 || eq === s.length - 1) throw usage(`${flag} key=value`);
  const raw = s.slice(eq + 1);
  let v: unknown = raw;
  try {
    v = JSON.parse(raw);
  } catch {
    // plain text
  }
  return [s.slice(0, eq), v];
}

/** `k=a,b` as [key, [a, b]] for a list operator; one value stays a single value. */
function listPair(flag: string, s: string): [string, unknown] {
  const eq = s.indexOf("=");
  if (eq < 1 || eq === s.length - 1) throw usage(`${flag} key=value[,value]`);
  const vals = s
    .slice(eq + 1)
    .split(",")
    .map((x) => pair(flag, `k=${x}`)[1]);
  return [s.slice(0, eq), vals.length === 1 ? vals[0] : vals];
}

/** The operator fields of the request body from `--set-once`, `--inc`, `--append`, `--remove`, `--unset`. */
export function operators(a: Args): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const obj = (flag: string, to: string, list: boolean, num = false) => {
    const given = a.all.get(flag) ?? [];
    if (!given.length) return;
    const m: Record<string, unknown> = {};
    for (const s of given) {
      const [k, v] = list ? listPair(flag, s) : pair(flag, s);
      if (num && (typeof v !== "number" || !Number.isFinite(v)))
        throw usage(`${flag} key=number`);
      m[k] = v;
    }
    out[to] = m;
  };
  obj("--set-once", "$setOnce", false);
  obj("--inc", "$inc", false, true);
  obj("--append", "$append", true);
  obj("--remove", "$remove", true);
  const unset = a.all.get("--unset") ?? [];
  if (unset.length) out.$unset = unset;
  return out;
}

/** `account:u1` is an account id; anything else is an anonymous id. */
function subjectOf(s: string): { subject?: string; accountId?: string } {
  return s.startsWith("account:") ? { accountId: s.slice("account:".length) } : { subject: s };
}

async function traits(e: Env): Promise<unknown> {
  const a = e.args;
  if (need(a, 1, USAGE) !== "set") throw usage(USAGE);
  const who = need(a, 2, USAGE);
  const ops = operators(a);
  const attributes = a.flags.has("--data") || a.flags.has("--file") ? readBody(a) : {};
  if (!Object.keys(attributes).length && !Object.keys(ops).length)
    throw new CliError("nothing to set: give --data or an operator flag", EXIT.USAGE);
  const s = subjectOf(who);
  const purposes = a.all.get("--purpose") ?? ["PURPOSE_PERSONALIZATION"];
  const env = {
    ...envelope("traits", attributes, { ...s, purposes }),
    ...ops,
  } as Record<string, unknown>;
  // the identity is the account when one is named: no throwaway anonymous id
  if (s.accountId) delete (env.subject as Record<string, unknown>).propertyIdScoped;
  const id = str(a, "--event-id");
  if (id) env.eventId = id;
  const seq = seqOf(str(a, "--seq"));
  if (seq !== undefined) env.seq = seq;
  const actor = actorOf(a);
  if (actor) env.actor = actor;
  const r = await client(e.ctx(), e.fetch).edge("POST", "v1/traits", {
    body: env,
    query: sendQuery(a),
  });
  sendNotes(e, r);
  return r;
}

export const command: Command = {
  names: ["traits"],
  summary: "write a person's traits with operators (`traits set <subject> --inc k=1 --unset k`)",
  help: { traits: USAGE },
  complete: { traits: ["set"] },
  run: traits,
};
