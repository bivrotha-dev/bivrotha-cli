import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { listAll, listQuery, readBody } from "../resources.ts";
import type { Env } from "./env.ts";

export const INTERESTS_HELP = `bivrotha interests aliases list [--kind=<kind>] [--search q] [--limit n] [--all]
bivrotha interests aliases set <kind> <to> <from>...
bivrotha interests aliases rm <kind> <from>
bivrotha interests aliases apply [--wait] [--timeout seconds]
bivrotha interests normalize <kind> <value>...
bivrotha interests settings get
bivrotha interests settings set [--event-weights name=5,...] [--half-life kind=days,...]
  [--default-event-weight n] [--default-half-life days] [--purchase-events a,b]
  [--data '<json>' | --file f.json]
  How interests are built: event weights, private half-lives, what a purchase does to an interest
  (afterPurchase) and the event attributes that become private kinds (interestAttributes). set is a
  merge-patch: --event-weights and --half-life merge by key (name=null removes a key), a flag left
  out keeps its value; --data / --file carry afterPurchase, interestAttributes and any other field
  of PUT /interests/settings, and the flags are merged over them.
  Interest values (docs/guides/profiles.md, Automatic interests). Every value is normalised the
  same way: Unicode NFKC, lower-case, "&" as " and ", punctuation dropped, spaces collapsed, at most
  64 bytes. A category path ("Shoes > Running") builds one interest per prefix.
  aliases set folds every <from> spelling onto <to> (up to 20,000 aliases per org); new events use
  it at once. aliases apply re-keys the profiles stored earlier as a job (--wait follows it).
  normalize shows what each value becomes, its canonical value and the nodes it would build.
  <kind> is brand, category, size or an item attribute name.`;

const enc = encodeURIComponent;

/** `a=1,b=null` -> {a: 1, b: null}: a map of names to numbers (null removes the key). */
function pairs(a: Env["args"], flag: string): Record<string, number | null> | undefined {
  const v = str(a, flag);
  if (v === undefined) return undefined;
  const out: Record<string, number | null> = {};
  for (const part of v.split(",")) {
    const [k, x, ...more] = part.split("=");
    const n = x === "null" ? null : Number(x);
    if (!k?.trim() || x === undefined || more.length || (n !== null && !Number.isFinite(n)))
      throw usage(`${flag} name=number,name=number (name=null removes the name)`);
    out[k.trim()] = n;
  }
  return out;
}

const number = (a: Env["args"], flag: string): number | undefined => {
  const v = str(a, flag);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isFinite(n)) throw usage(`${flag} <number>`);
  return n;
};

/** The PUT /interests/settings body of `interests settings set`: --data/--file, the flags over it. */
export function settingsBody(a: Env["args"]): Record<string, unknown> {
  const base = has(a, "--data", "--file") ? readBody(a) : {};
  const events = str(a, "--purchase-events");
  const flags = {
    eventWeights: pairs(a, "--event-weights"),
    halfLifeDays: pairs(a, "--half-life"),
    defaultEventWeight: number(a, "--default-event-weight"),
    defaultPrivateHalfLifeDays: number(a, "--default-half-life"),
    ...(events !== undefined ? { purchaseEvents: events.split(",").map((x) => x.trim()) } : {}),
  };
  return {
    ...base,
    ...Object.fromEntries(Object.entries(flags).filter(([, v]) => v !== undefined)),
  };
}
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
type Job = { id?: string; jobId?: string; status?: string; error?: string | null };

export async function interests(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const sub = a.pos[1];
  if (sub === "normalize") {
    const kind = need(a, 2, "bivrotha interests normalize <kind> <value>...");
    const values = a.pos.slice(3);
    if (!values.length) throw usage("bivrotha interests normalize <kind> <value>...");
    return c.mgmt("POST", "interests/normalize", { body: { kind, values } });
  }
  if (sub === "settings") {
    const verb = a.pos[2] ?? "get";
    if (verb === "get") return c.mgmt("GET", "interests/settings");
    if (verb === "set") {
      const body = settingsBody(a);
      if (!Object.keys(body).length) throw usage(INTERESTS_HELP);
      return c.mgmt("PUT", "interests/settings", { body });
    }
    throw usage(INTERESTS_HELP);
  }
  if (sub !== "aliases") throw usage(INTERESTS_HELP);
  const verb = a.pos[2] ?? "list";
  if (verb === "list" || verb === "ls") {
    if (has(a, "--kind") && str(a, "--kind") === undefined) throw usage("--kind=<kind>");
    const q = { ...listQuery(a), kind: str(a, "--kind"), search: str(a, "--search") };
    return has(a, "--all")
      ? listAll(c, "interests/aliases", q, a, e.io.out)
      : c.mgmt("GET", "interests/aliases", { query: q });
  }
  if (verb === "set") {
    const what = "bivrotha interests aliases set <kind> <to> <from>...";
    const kind = need(a, 3, what);
    const to = need(a, 4, what);
    const from = a.pos.slice(5);
    if (!from.length) throw usage(what);
    return c.mgmt("PUT", "interests/aliases", { body: { kind, from, to } });
  }
  if (verb === "rm" || verb === "remove" || verb === "delete") {
    const what = "bivrotha interests aliases rm <kind> <from>";
    const kind = need(a, 3, what);
    const from = need(a, 4, what);
    return c.mgmt("DELETE", "interests/aliases", { query: { kind, from } });
  }
  if (verb === "apply") {
    const started = (await c.mgmt("POST", "interests/aliases/apply")) as Job;
    if (!has(a, "--wait")) return started;
    const id = started.jobId ?? started.id ?? "";
    const t = Number(str(a, "--timeout") ?? 300);
    if (!Number.isFinite(t) || t < 0) throw usage("--timeout <seconds>");
    const until = Date.now() + t * 1000;
    for (;;) {
      const job = (await c.mgmt("GET", `interests/aliases/apply/${enc(id)}`)) as Job;
      if (job.status === "succeeded") return job;
      if (job.status === "failed" || job.status === "cancelled")
        throw new CliError(`job ${id} ${job.status}${job.error ? `: ${job.error}` : ""}`);
      const left = until - Date.now();
      if (left <= 0)
        throw new CliError(
          `job ${id} is still ${job.status} after ${t} s (it keeps running)`,
          EXIT.UNAVAILABLE,
        );
      await sleep(Math.min(2000, left));
    }
  }
  throw usage(INTERESTS_HELP);
}

export const command: Command = {
  names: ["interests", "interest"],
  run: interests,
  summary:
    "aliases list|set|rm|apply, normalize, settings get|set: how interests are spelled, folded and built",
  help: { interests: INTERESTS_HELP },
  complete: { interests: ["aliases", "normalize", "settings"] },
};
