import { readFileSync } from "node:fs";
import { parseYaml } from "../apply/yaml.ts";
import { CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { listAll, listQuery } from "../resources.ts";
import type { Env } from "./env.ts";

export const TAXONOMY_HELP = `bivrotha taxonomy list [--search text]
bivrotha taxonomy propose --file nodes.json|yaml     up to 500 nodes: [{parent, label, halfLifeDays?}] or {nodes: [...]}
bivrotha taxonomy propose --parent <node> --label <text> [--half-life-days n]
bivrotha taxonomy proposals [--state pending|approved|rejected] [--sort created_at|-created_at|id|-id] [--limit n] [--all]
bivrotha taxonomy proposals <id>                     one proposal with its state and the reviewer's note
  The network taxonomy and the nodes your org proposed. A node's id is its parent, a dot and the label as
  a slug (never send one); a node can hang under an earlier node of the same file by that derived id.
  Each node answers pending, duplicate (already there or proposed) or rejected with an error. The
  platform owner decides within reviewTargetDays (5) business days; an approved node is live for mapping
  at the next engine start.`;

/** The nodes of a propose call: a file (array or {nodes}) or one node from flags. */
export function proposeBody(e: Env): { nodes: unknown[] } {
  const a = e.args;
  const f = str(a, "--file");
  if (f) {
    const t = readFileSync(f, "utf8");
    const v: unknown = /\.ya?ml$/.test(f) ? parseYaml(t) : JSON.parse(t);
    const nodes = Array.isArray(v) ? v : (v as { nodes?: unknown })?.nodes;
    if (!Array.isArray(nodes) || nodes.length === 0 || nodes.length > 500)
      throw new CliError("--file must hold 1 to 500 nodes: an array or {nodes: [...]}", EXIT.USAGE);
    return { nodes };
  }
  const parent = str(a, "--parent");
  const label = str(a, "--label");
  if (!parent || !label)
    throw usage("bivrotha taxonomy propose --file nodes.json | --parent <node> --label <text>");
  const h = str(a, "--half-life-days");
  if (h !== undefined && !/^\d+$/.test(h)) throw usage("--half-life-days 1..3650");
  return { nodes: [{ parent, label, ...(h !== undefined ? { halfLifeDays: Number(h) } : {}) }] };
}

export async function taxonomy(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const sub = a.pos[1] ?? "list";
  if (sub === "list" || sub === "ls") {
    const nodes = (await c.mgmt("GET", "taxonomy")) as { id: string; label: string }[];
    const q = str(a, "--search")?.toLowerCase();
    return q ? nodes.filter((n) => `${n.id} ${n.label}`.toLowerCase().includes(q)) : nodes;
  }
  if (sub === "propose") return c.mgmt("POST", "taxonomy/proposals", { body: proposeBody(e) });
  if (sub === "proposals" && a.pos[2])
    return c.mgmt("GET", `taxonomy/proposals/${encodeURIComponent(a.pos[2])}`);
  if (sub === "proposals") {
    const q = { ...listQuery(a), state: str(a, "--state") };
    return has(a, "--all")
      ? listAll(c, "taxonomy/proposals", q, a, e.io.out)
      : c.mgmt("GET", "taxonomy/proposals", { query: q });
  }
  throw usage("bivrotha taxonomy list|propose|proposals");
}

export const command: Command = {
  names: ["taxonomy"],
  run: taxonomy,
  help: { taxonomy: TAXONOMY_HELP },
  complete: { taxonomy: ["list", "propose", "proposals"] },
};
