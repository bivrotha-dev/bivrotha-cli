import { readFileSync } from "node:fs";
import { type Args, CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client, envelope } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";
import { actorOf, sendNotes, sendQuery, seqOf } from "./events.ts";

const USAGE = `bivrotha traits set <subject> [--data '{"plan":"pro","old":null}'] [--set-once k=v]...
    [--inc k=n]... [--append k=v[,v]]... [--remove k=v[,v]]... [--unset k]...
    [--scope org|property] [--purpose p] [--seq n] [--event-id id] [--actor-kind k [--actor-id id]]
    [--dry-run] [--wait]
bivrotha traits import <file.ndjson|file.csv> [--scope org|property] [--purpose p] [--dry-run]
    [--atomic]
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
  id: send the same --event-id again and a retry does not count twice.
  --scope property (EV-76) makes the value the property's own: other properties and the org-wide
  read never show it. The default, org, is the person's value.
  traits import writes many accounts (POST /v1/traits/batch, 1000 rows per request, server key
  only). A .csv file has a header row: the first column is the account id and every other column
  is a trait (values are JSON when they parse, an empty cell is skipped). Any other file is NDJSON,
  one row per line, either {"accountId":"u1","traits":{"plan":"pro"}} or the edge's row
  ({"subject":{"accountId":"u1"},"attributes":{...},"$inc":{...},"occurredAt":"..."}). A value
  with an older occurredAt never replaces a newer one. A --purpose names the purpose of every
  row (default PURPOSE_PERSONALIZATION).`;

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
      if (num && (typeof v !== "number" || !Number.isFinite(v))) throw usage(`${flag} key=number`);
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

/** `--scope org|property` as the body field of a trait write; undefined sends nothing (org). */
function scopeOf(a: Args): "property" | undefined {
  const v = str(a, "--scope");
  if (v === undefined || v === "org") return undefined;
  if (v !== "property") throw usage("--scope is org or property");
  return "property";
}

/** One CSV line as cells; double quotes wrap a cell that holds a comma or a quote ("" is a quote). */
export function csvCells(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (c === '"') q = false;
      else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

/**
 * The rows of a `traits import` file: CSV (first column the account id, the header names the
 * traits) or NDJSON (the edge's row, or the short {accountId, traits}).
 */
export function importRows(file: string, text: string): Record<string, unknown>[] {
  if (/\.csv$/i.test(file)) {
    const lines = text.split(/\r?\n/).filter((l) => l.trim());
    const head = csvCells(lines[0] ?? "").map((h) => h.trim());
    if (head.length < 2 || !head[0])
      throw new CliError("csv needs a header: account id, then trait names", EXIT.INVALID);
    return lines.slice(1).map((l, i) => {
      const cells = csvCells(l);
      const id = (cells[0] ?? "").trim();
      if (!id) throw new CliError(`line ${i + 2}: no account id`, EXIT.INVALID);
      const attributes: Record<string, unknown> = {};
      head.slice(1).forEach((h, j) => {
        const raw = (cells[j + 1] ?? "").trim();
        if (!h || raw === "") return;
        attributes[h] = pair(h, `k=${raw}`)[1];
      });
      return { subject: { accountId: id }, attributes };
    });
  }
  return text
    .split(/\r?\n/)
    .map((l, i) => [l, i + 1] as const)
    .filter(([l]) => l.trim())
    .map(([l, n]) => {
      let r: Record<string, unknown>;
      try {
        r = JSON.parse(l) as Record<string, unknown>;
      } catch {
        throw new CliError(`line ${n}: not JSON`, EXIT.INVALID);
      }
      if (!r || typeof r !== "object" || Array.isArray(r))
        throw new CliError(`line ${n}: not a JSON object`, EXIT.INVALID);
      if (typeof r.accountId !== "string") return r;
      const { accountId, traits, ...rest } = r;
      return { subject: { accountId }, attributes: traits ?? {}, ...rest };
    });
}

const COUNTS = ["accepted", "quarantined", "duplicate", "test", "rejected"] as const;

async function importTraits(e: Env): Promise<unknown> {
  const a = e.args;
  const file = need(a, 2, USAGE);
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    throw new CliError(`cannot read ${file}`, EXIT.USAGE);
  }
  const scope = scopeOf(a);
  const rows = importRows(file, text).map((r) => ({ ...(scope ? { scope } : {}), ...r }));
  if (!rows.length) throw new CliError("no rows in the file", EXIT.USAGE);
  const purposes = a.all.get("--purpose") ?? ["PURPOSE_PERSONALIZATION"];
  const total: Record<string, number> = { rows: rows.length, requests: 0 };
  for (const k of COUNTS) total[k] = 0;
  const c = client(e.ctx(), e.fetch);
  for (let i = 0; i < rows.length; i += 1000) {
    const r = (await c.edge("POST", "v1/traits/batch", {
      body: { purposes, traits: rows.slice(i, i + 1000) },
      query: { ...sendQuery(a), ...(a.flags.has("--atomic") ? { atomic: 1 } : {}) },
    })) as Record<string, unknown> | undefined;
    total.requests = (total.requests ?? 0) + 1;
    for (const k of COUNTS)
      total[k] = (total[k] ?? 0) + (typeof r?.[k] === "number" ? (r[k] as number) : 0);
  }
  return total;
}

async function traits(e: Env): Promise<unknown> {
  const a = e.args;
  const sub = need(a, 1, USAGE);
  if (sub === "import") return importTraits(e);
  if (sub !== "set") throw usage(USAGE);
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
    ...(scopeOf(a) ? { scope: "property" } : {}),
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
  summary:
    "write traits: one person with operators (`traits set <subject> --inc k=1`), or many from a file (`traits import file.csv`)",
  help: { traits: USAGE },
  complete: { traits: ["set", "import"] },
  run: traits,
};
