import { readFileSync } from "node:fs";
import { parseYaml } from "../apply/yaml.ts";
import { CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { listAll, listQuery } from "../resources.ts";
import type { Env } from "./env.ts";

export const MAPPING_VALUES_HELP = `bivrotha mappings values put --field <name> --file map.json|yaml [--event <name>] [--mode merge|replace]
bivrotha mappings values list --field <name> [--event <name>] [--search text] [--limit n] [--all]
bivrotha mappings values delete --field <name> --value <v> [--event <name>]
bivrotha mappings unmapped --field <name> [--event <name>] [--sort -events|-items|-lastSeenAt] [--limit n] [--all]
  Maps many values of one field to taxonomy nodes: {"Sneakers": "commerce.fashion.footwear.sneakers", "Old": null}
  (up to 5000 entries per call; null removes one; --mode replace also removes the entries not in the file).
  With --event the field is an attribute of that event name; without it, a catalog item field (category or
  brand). Values are compared without case, spacing or punctuation. unmapped lists what nothing mapped yet
  with its events and items counts and up to three suggested nodes.`;

/** The map of a put: the file as {map: {...}} or the bare object. */
export function mapOf(file: string): Record<string, string | null> {
  const t = readFileSync(file, "utf8");
  const v: unknown = /\.ya?ml$/.test(file) ? parseYaml(t) : JSON.parse(t);
  const m = v && typeof v === "object" && "map" in v ? (v as { map: unknown }).map : v;
  if (!m || typeof m !== "object" || Array.isArray(m) || Object.keys(m).length === 0)
    throw new CliError("--file must hold an object of value -> node id (null removes)", EXIT.USAGE);
  if (Object.keys(m).length > 5000)
    throw new CliError("--file holds more than 5000 entries: split it", EXIT.USAGE);
  return m as Record<string, string | null>;
}

const target = (e: Env) => {
  const field = str(e.args, "--field");
  if (!field) throw usage(MAPPING_VALUES_HELP);
  return { field, eventName: str(e.args, "--event") };
};

export async function mappingValues(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const t = target(e);
  if (a.pos[1] === "unmapped") {
    const q = { ...listQuery(a), ...t, sort: str(a, "--sort") };
    return has(a, "--all")
      ? listAll(c, "mappings/unmapped", q, a, e.io.out)
      : c.mgmt("GET", "mappings/unmapped", { query: q });
  }
  const sub = a.pos[2] ?? "list";
  if (sub === "put") {
    const f = str(a, "--file");
    const mode = str(a, "--mode") ?? "merge";
    if (!f || (mode !== "merge" && mode !== "replace")) throw usage(MAPPING_VALUES_HELP);
    return c.mgmt("PUT", "mappings/values", {
      body: { ...t, map: mapOf(f), mode },
    });
  }
  if (sub === "list" || sub === "ls") {
    const q = { ...listQuery(a), ...t };
    return has(a, "--all")
      ? listAll(c, "mappings/values", q, a, e.io.out)
      : c.mgmt("GET", "mappings/values", { query: q });
  }
  if (sub === "delete" || sub === "rm") {
    const value = str(a, "--value");
    if (!value) throw usage(MAPPING_VALUES_HELP);
    return c.mgmt("DELETE", "mappings/values", { query: { ...t, value } });
  }
  throw usage("bivrotha mappings values put|list|delete, bivrotha mappings unmapped");
}

export const command: Command = {
  names: ["mappings", "mapping"],
  // the other `mappings` words (list, put, bulk, coverage) stay with commands/mappings.ts
  when: (a) => a.pos[1] === "values" || a.pos[1] === "unmapped",
  run: mappingValues,
  help: { "mappings values": MAPPING_VALUES_HELP },
  complete: {},
};
