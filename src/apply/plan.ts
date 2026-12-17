import { createHash } from "node:crypto";
import { parseYaml } from "./yaml.ts";

export const KINDS = [
  "properties",
  "sources",
  "destinations",
  "audiences",
  "schemas",
  "transformations",
  "flags",
] as const;
export type Kind = (typeof KINDS)[number];
export type Item = Record<string, unknown> & { name: string };
export type Config = Partial<Record<Kind, Item[]>>;

export interface Change {
  op: "create" | "update" | "delete";
  kind: Kind;
  name: string;
  /** field -> [live, desired] for updates */
  fields?: Record<string, [unknown, unknown]>;
  id?: string;
  desired?: Item;
}

/**
 * Flags are keyed by property and flag key, so an item's identity is `<propertyId>/<key>`; `name`
 * may be omitted (FLG-8).
 */
export function flagName(it: Record<string, unknown>): void {
  if (typeof it.propertyId !== "string" || typeof it.key !== "string")
    throw new Error("flags: every flag needs propertyId and key");
  const want = `${it.propertyId}/${it.key}`;
  if (it.name !== undefined && it.name !== want)
    throw new Error(`flags: name must be "${want}" or omitted`);
  it.name = want;
}

export function parseConfig(text: string): Config {
  const t = text.trimStart();
  const raw = (t.startsWith("{") ? JSON.parse(text) : parseYaml(text)) as Record<string, unknown>;
  const cfg: Config = {};
  for (const [k, v] of Object.entries(raw ?? {})) {
    if (!(KINDS as readonly string[]).includes(k)) throw new Error(`unknown resource kind "${k}"`);
    if (!Array.isArray(v)) throw new Error(`${k}: expected a list`);
    const seen = new Set<string>();
    for (const it of v as Item[]) {
      if (k === "flags") flagName(it);
      if (typeof it?.name !== "string" || !it.name) throw new Error(`${k}: item without name`);
      if (seen.has(it.name)) throw new Error(`${k}: duplicate name "${it.name}"`);
      seen.add(it.name);
    }
    cfg[k as Kind] = v as Item[];
  }
  return cfg;
}

const eq = (a: unknown, b: unknown): boolean => stable(a) === stable(b);
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(",")}]`;
  if (v && typeof v === "object")
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`)
      .join(",")}}`;
  return JSON.stringify(v ?? null);
}

/** The destinations API lists config as per-key sha256 digests (never values); compare the same way. */
const sha = (v: unknown) => createHash("sha256").update(String(v)).digest("hex");
function view(kind: Kind, d: Item): Item {
  if (kind === "flags") {
    // The API returns times as ISO with milliseconds; compare instants, not spellings.
    const t = (v: unknown) =>
      typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : v;
    const out: Item = { ...d };
    for (const k of ["start_at", "end_at"]) if (k in out) out[k] = t(out[k]);
    return out;
  }
  const c = d.config;
  if (kind !== "destinations" || !c || typeof c !== "object") return d;
  return { ...d, config: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, sha(v)])) };
}

// A source stores only its name (write key), property and tags; other YAML fields cannot be stored, so never count as drift.
const STORED: Partial<Record<Kind, string[]>> = { sources: ["propertyId", "tags"] };

/** Desired vs live. Only fields named in the config are compared, so server-managed fields never cause drift. */
export function plan(
  desired: Config,
  live: Partial<Record<Kind, Item[]>>,
  prune = false,
): Change[] {
  const out: Change[] = [];
  for (const kind of KINDS) {
    const want = desired[kind];
    if (!want) continue; // kind not managed by this file
    const have = new Map((live[kind] ?? []).map((i) => [i.name, i]));
    for (const d of want) {
      const l = have.get(d.name);
      have.delete(d.name);
      if (!l) {
        out.push({ op: "create", kind, name: d.name, desired: d });
        continue;
      }
      const fields: Record<string, [unknown, unknown]> = {};
      for (const [k, v] of Object.entries(view(kind, d)))
        if ((STORED[kind]?.includes(k) ?? true) && !eq(l[k], v)) fields[k] = [l[k], v];
      if (Object.keys(fields).length)
        out.push({ op: "update", kind, name: d.name, fields, id: String(l.id ?? ""), desired: d });
    }
    if (prune)
      for (const l of have.values())
        out.push({ op: "delete", kind, name: l.name, id: String(l.id ?? "") });
  }
  return out;
}

const SECRET = /config|key|secret|token|password|credential/i;
const redact = (k: string, v: unknown) => (SECRET.test(k) ? "***" : JSON.stringify(v ?? null));

export function formatPlan(changes: Change[]): string {
  if (!changes.length) return "No changes. Live state matches config.\n";
  const sym = { create: "+", update: "~", delete: "-" };
  const lines = changes.flatMap((c) => [
    `${sym[c.op]} ${c.kind}/${c.name} (${c.op})`,
    ...Object.entries(c.fields ?? {}).map(
      ([k, [a, b]]) => `    ${k}: ${redact(k, a)} -> ${redact(k, b)}`,
    ),
  ]);
  const n = (o: string) => changes.filter((c) => c.op === o).length;
  return `${lines.join("\n")}\n\nPlan: ${n("create")} to create, ${n("update")} to update, ${n("delete")} to delete.\n`;
}
