import { readFileSync } from "node:fs";
import { parseYaml } from "../apply/yaml.ts";
import { CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const MAPPINGS_HELP = `bivrotha mappings list [--event name]
bivrotha mappings put --event <name> --source-path </pointer> [--node <id>] [--match <op>:<value>] [--weight 0..1]
bivrotha mappings put --event <name> --source-path </pointer> --value-map file.json   {"source value": "node id", ...}
bivrotha mappings bulk --event <name> --source-path </pointer> --file rules.json|yaml   [{match?, taxonomyNodeId, weight?}]
bivrotha mappings coverage [--event name] [--source-path /p] [--limit n] [--values]
bivrotha mappings interest-contexts [--set event=buy|sell|source|none|default,...]
bivrotha mappings suggest --event <name> [--source-path /p] [--limit n] [--min-score 0.05..1]
bivrotha mappings apply --event <name> --source-path </pointer> [--min-score 0.05..1]
  Maps an event field to taxonomy nodes. --match limits a rule to some values: equals:<v>, one_of:<a,b,c>
  (up to 200), prefix:<v> or contains:<v>; without it the rule applies to every value. Values are compared
  without case, spacing or punctuation. Rules are tried equals, one_of, prefix, contains, any: the first
  match wins, and a rule with the same match replaces the stored one. coverage lists, per field, the
  values nothing matched yet with their counts, and the share of events and of distinct values that reach
  no node. suggest lists, for each unmatched value, up to three taxonomy nodes it looks like with a score;
  apply writes the best suggestion at or above --min-score (default 0.5) of each value into the field's
  value map and keeps the entries it has. interest-contexts lists whose interest each event name builds
  (MK-6); --set changes some of them ("default" takes the vocabulary's context back).`;

const OPS: Record<string, string> = {
  equals: "equals",
  one_of: "oneOf",
  oneof: "oneOf",
  "one-of": "oneOf",
  prefix: "prefix",
  contains: "contains",
};

/** `equals:red`, `one_of:a,b,c`, `prefix:x`, `contains:y` as the API's `match` object. */
export function parseMatch(s: string): Record<string, string | string[]> {
  const i = s.indexOf(":");
  const key = OPS[s.slice(0, i).toLowerCase()];
  const v = s.slice(i + 1);
  if (i < 1 || !key || !v)
    throw usage("--match equals:<v> | one_of:<a,b,c> | prefix:<v> | contains:<v>");
  const list = v
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  return { [key]: key === "oneOf" ? list : v };
}

const readFile = (f: string): unknown => {
  const t = readFileSync(f, "utf8");
  return /\.ya?ml$/.test(f) ? parseYaml(t) : JSON.parse(t);
};

/** PUT /mappings body from flags. */
export function putBody(e: Env): Record<string, unknown> {
  const a = e.args;
  const eventName = str(a, "--event");
  const sourcePath = str(a, "--source-path");
  const node = str(a, "--node");
  const vm = str(a, "--value-map");
  if (!eventName || !sourcePath || (!node && !vm))
    throw usage(
      "bivrotha mappings put --event <name> --source-path </pointer> (--node <id> [--match op:value] | --value-map file.json)",
    );
  const m = str(a, "--match");
  if (m && !node) throw usage("--match needs --node");
  const w = str(a, "--weight");
  if (w !== undefined && !(Number(w) >= 0 && Number(w) <= 1)) throw usage("--weight 0..1");
  return {
    eventName,
    sourcePath,
    ...(node ? { taxonomyNodeId: node } : {}),
    ...(m ? { match: parseMatch(m) } : {}),
    ...(vm ? { valueMap: readFile(vm) } : {}),
    ...(w !== undefined ? { weight: Number(w) } : {}),
  };
}

/** `a=sell,b=none,c=default` as the API's `interestContexts` (default is null: the vocabulary's own). */
export function interestContextsBody(s: string): {
  interestContexts: Record<string, string | null>;
} {
  const out: Record<string, string | null> = {};
  for (const part of s.split(",").filter(Boolean)) {
    const [name, ctx, ...rest] = part.split("=").map((x) => x.trim());
    if (!name || !ctx || rest.length || !["buy", "sell", "source", "none", "default"].includes(ctx))
      throw usage("--set event=buy|sell|source|none|default[,event=...]");
    out[name] = ctx === "default" ? null : ctx;
  }
  return { interestContexts: out };
}

export async function mappings(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const sub = a.pos[1] ?? "list";
  if (sub === "list" || sub === "ls")
    return c.mgmt("GET", "mappings", { query: { event: str(a, "--event") } });
  if (sub === "put") return c.mgmt("PUT", "mappings", { body: putBody(e) });
  if (sub === "bulk") {
    const eventName = str(a, "--event");
    const sourcePath = str(a, "--source-path");
    const f = str(a, "--file");
    if (!eventName || !sourcePath || !f)
      throw usage(
        "bivrotha mappings bulk --event <name> --source-path </pointer> --file rules.json",
      );
    const v = readFile(f);
    const rules = Array.isArray(v) ? v : (v as { rules?: unknown })?.rules;
    if (!Array.isArray(rules) || rules.length === 0 || rules.length > 1000)
      throw new CliError(
        "--file must hold 1 to 1000 rules: an array or {rules: [...]}",
        EXIT.USAGE,
      );
    return c.mgmt("PUT", "mappings/bulk", { body: { eventName, sourcePath, rules } });
  }
  if (sub === "coverage")
    return c.mgmt("GET", "mappings/coverage", {
      query: {
        event: str(a, "--event"),
        sourcePath: str(a, "--source-path"),
        limit: str(a, "--limit"),
        values: has(a, "--values") ? "true" : undefined,
      },
    });
  if (sub === "interest-contexts") {
    const set = str(a, "--set");
    if (!set) return c.mgmt("GET", "mappings/interest-contexts");
    return c.mgmt("PUT", "mappings/interest-contexts", { body: interestContextsBody(set) });
  }
  if (sub === "suggest") {
    const eventName = str(a, "--event");
    if (!eventName) throw usage("bivrotha mappings suggest --event <name> [--source-path /p]");
    return c.mgmt("GET", "mappings/suggestions", {
      query: {
        event: eventName,
        sourcePath: str(a, "--source-path"),
        limit: str(a, "--limit"),
        minScore: str(a, "--min-score"),
      },
    });
  }
  if (sub === "apply") {
    const eventName = str(a, "--event");
    const sourcePath = str(a, "--source-path");
    if (!eventName || !sourcePath)
      throw usage(
        "bivrotha mappings apply --event <name> --source-path </pointer> [--min-score n]",
      );
    const m = str(a, "--min-score");
    if (m !== undefined && !(Number(m) >= 0.05 && Number(m) <= 1))
      throw usage("--min-score 0.05..1");
    return c.mgmt("POST", "mappings/suggestions/apply", {
      body: { eventName, sourcePath, ...(m !== undefined ? { minScore: Number(m) } : {}) },
    });
  }
  throw usage("bivrotha mappings list|put|bulk|coverage|interest-contexts|suggest|apply");
}

export const command: Command = {
  names: ["mappings", "mapping"],
  run: mappings,
  help: { mappings: MAPPINGS_HELP },
  complete: {
    mappings: ["list", "put", "bulk", "coverage", "interest-contexts", "suggest", "apply"],
  },
};
