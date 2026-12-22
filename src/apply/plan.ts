import { createHash } from "node:crypto";
import { arrangeAudiences } from "./audienceRefs.ts";
import { adapter, type Item, KINDS, type Kind, stable } from "./kinds.ts";
import { metaFieldsOf } from "./meta.ts";
import { RENAMEABLE, renameRefused } from "./rename.ts";
import { parseYaml } from "./yaml.ts";

export { type Item, KINDS, type Kind } from "./kinds.ts";
export type Config = Partial<Record<Kind, Item[]>>;

/** Top-level keys that are not resources (handled by load.ts). */
export const META = [
  "$schema",
  "version",
  "variables",
  "environments",
  "orgs",
  "include",
  "defaults",
];

export interface Change {
  op: "create" | "update" | "delete";
  kind: Kind;
  name: string;
  /** field -> [live, desired] for updates */
  fields?: Record<string, [unknown, unknown]>;
  id?: string;
  desired?: Item;
  live?: Item;
  /** The live resource differs from what the last apply wrote: someone edited it outside the file (CFG-5). */
  drift?: boolean;
  /** The item was renamed in the file (`renamedFrom: old`): this is a move of the live resource, not a delete and a create. */
  movedFrom?: string;
  /** OP-30: who edited the live resource outside the file, and when (from the server's drift marks). */
  driftBy?: string;
  driftAt?: string;
}

/** Resource digests recorded by the last apply, by `${kind}/${key}`. */
export type State = Map<string, string>;

/** OP-30: the server's drift marks by `${kind}/${key}`: who edited the resource outside the file and when. */
export type DriftMarks = Map<string, { by: string; at: string }>;

export function parseConfig(text: string): Config {
  const t = text.trimStart();
  const raw = (t.startsWith("{") ? JSON.parse(text) : parseYaml(text)) as Record<string, unknown>;
  return configFromRaw(raw);
}

export function configFromRaw(raw: Record<string, unknown> | null): Config {
  const cfg: Config = {};
  for (const [k, v] of Object.entries(raw ?? {})) {
    // `defaults` and `x-*` hold anchors (`defaults: &d {..}`, then `<<: *d`); they are not resources
    if (META.includes(k) || k.startsWith("x-")) continue;
    if (!(KINDS as readonly string[]).includes(k))
      throw new Error(`unknown resource kind "${k}" (known: ${KINDS.join(", ")})`);
    const a = adapter(k as Kind);
    const list = a.singleton && v && !Array.isArray(v) ? [v] : v;
    if (!Array.isArray(list)) throw new Error(`${k}: expected a ${a.singleton ? "map" : "list"}`);
    const seen = new Set<string>();
    cfg[k as Kind] = list.map((raw0) => {
      const it = raw0 as Record<string, unknown>;
      if (!it || typeof it !== "object") throw new Error(`${k}: items must be maps`);
      a.check?.(it);
      const name = typeof it.name === "string" && it.name ? it.name : a.label?.(it);
      if (!name || name === "undefined") throw new Error(`${k}: item without name`);
      const item = { ...it, name } as Item;
      if (item.renamedFrom !== undefined && !RENAMEABLE.has(k))
        throw new Error(renameRefused(k, name));
      const key = a.key(item);
      if (seen.has(key)) throw new Error(`${k}: duplicate "${key}"`);
      seen.add(key);
      return item;
    });
  }
  return cfg;
}

const eq = (a: unknown, b: unknown): boolean => stable(a) === stable(b);
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Fields of a desired item that the plan compares (and that the state digest covers). */
export function comparedFields(kind: Kind, d: Item): string[] {
  const a = adapter(kind);
  return Object.keys(d).filter(
    (k) =>
      k !== "name" &&
      k !== "renamedFrom" &&
      k !== "property" &&
      !a.writeOnly?.includes(k) &&
      // labels and description of a kind that keeps them are always compared when the file states them
      ((a.compare?.includes(k) ?? true) || (metaFieldsOf(a) as readonly string[]).includes(k)),
  );
}

/** sha256 of an item projected onto the fields the file manages; same value for desired (viewed) and live when in sync. */
export function resourceDigest(_kind: Kind, fields: string[], i: Record<string, unknown>): string {
  return sha(stable(Object.fromEntries(fields.map((f) => [f, i[f] ?? null]))));
}

const viewed = (kind: Kind, d: Item) => adapter(kind).view?.(d) ?? d;

/** Desired vs live. Only fields named in the config are compared, so server-managed fields never cause drift. */
export function plan(desired: Config, live: Config, prune = false, state?: State): Change[] {
  const out: Change[] = [];
  for (const kind of KINDS) {
    const given = desired[kind];
    if (!given) continue; // kind not managed by this file
    // AJ-7: audiences are written after the ones they read, with the names of existing ones as ids
    const want = kind === "audiences" ? arrangeAudiences(given, live[kind] ?? []) : given;
    const a = adapter(kind);
    const have = new Map((live[kind] ?? []).map((i) => [a.key(i), i]));
    for (const d0 of want) {
      // `renamedFrom: old` (a name, for a kind whose identity holds the name) makes a rename a move of the live item
      const { renamedFrom, ...rest } = d0 as Item & { renamedFrom?: unknown };
      const d = rest as Item;
      const key = a.key(d);
      let l = have.get(key);
      let movedFrom: string | undefined;
      if (!l && typeof renamedFrom === "string" && renamedFrom !== d.name) {
        const oldKey = a.key({ ...d, name: renamedFrom });
        const old = oldKey === key ? undefined : have.get(oldKey);
        if (old) {
          l = old;
          movedFrom = renamedFrom;
          have.delete(oldKey);
        }
      }
      have.delete(key);
      const recorded = state?.get(`${kind}/${key}`);
      if (!l) {
        // Recorded but gone: deleted in the dashboard.
        const drift = recorded ? { drift: true } : {};
        out.push({ op: "create", kind, name: d.name, desired: d, ...drift });
        continue;
      }
      const v = viewed(kind, d);
      const fs = comparedFields(kind, d);
      const fields: Record<string, [unknown, unknown]> = movedFrom
        ? { name: [movedFrom, d.name] }
        : {};
      for (const k of fs) if (!eq(l[k], v[k])) fields[k] = [l[k], v[k]];
      if (!Object.keys(fields).length) continue;
      const drift = recorded !== undefined && recorded !== resourceDigest(kind, fs, l);
      out.push({
        op: "update",
        kind,
        name: d.name,
        fields,
        id: String(l.id ?? ""),
        desired: d,
        live: l,
        ...(movedFrom ? { movedFrom } : {}),
        ...(drift ? { drift } : {}),
      });
    }
    if (prune && a.remove)
      for (const l of have.values())
        out.push({ op: "delete", kind, name: l.name, id: String(l.id ?? ""), live: l });
  }
  return out;
}

const SECRET = /config|key|secret|token|password|credential|dsn/i;
const redact = (k: string, v: unknown) => (SECRET.test(k) ? "***" : JSON.stringify(v ?? null));

/** A copy of an item for output, with every secret-looking field replaced by `***` (as `formatPlan` does). */
export function redactItem(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(redactItem);
  if (v && typeof v === "object")
    return Object.fromEntries(
      Object.entries(v).map(([k, x]) => [k, SECRET.test(k) ? "***" : redactItem(x)]),
    );
  return v;
}

const driftNote = (c: Change) =>
  c.drift
    ? `  [drift: edited outside config${c.driftBy ? ` by ${c.driftBy}` : ""}${c.driftAt ? ` at ${c.driftAt}` : ""}]`
    : "";

/** `origin` names the file an item came from when the config is split over files (include). */
export function formatPlan(changes: Change[], origin?: (c: Change) => string | undefined): string {
  if (!changes.length) return "No changes. Live state matches config.\n";
  const sym = { create: "+", update: "~", delete: "-" };
  const lines = changes.flatMap((c) => [
    `${sym[c.op]} ${c.kind}/${c.name}${origin?.(c) ? ` (${origin(c)})` : ""} (${c.movedFrom ? `move from ${c.movedFrom}` : c.op})${driftNote(c)}`,
    ...Object.entries(c.fields ?? {}).map(
      ([k, [a, b]]) => `    ${k}: ${redact(k, a)} -> ${redact(k, b)}`,
    ),
  ]);
  const n = (o: string) => changes.filter((c) => c.op === o).length;
  const d = changes.filter((c) => c.drift).length;
  const drift = d
    ? ` ${d} drifted (edited outside config; apply overwrites, --on-drift adopt keeps them).`
    : "";
  const counts = `${n("create")} to create, ${n("update")} to update, ${n("delete")} to delete.`;
  return `${lines.join("\n")}\n\nPlan: ${counts}${drift}\n`;
}

/**
 * What an approver signs off: op, kind, name and changed fields of each change. A service account is
 * also a member, which the server gates as `users/service-account:<name>` (CFG-8), so its change
 * lists that entry as well and one approval covers both gates.
 */
export const summarize = (changes: Change[]) =>
  changes.flatMap((c) => {
    const one = {
      op: c.op,
      kind: c.kind as string,
      name: c.name,
      fields: c.op === "update" ? Object.keys(c.fields ?? {}) : comparedFieldsOf(c),
    };
    return c.kind === "serviceAccounts"
      ? [one, { ...one, kind: "users", name: `service-account:${c.name}` }]
      : [one];
  });
const comparedFieldsOf = (c: Change) => (c.desired ? comparedFields(c.kind, c.desired) : []);

/** Binds an approval to the exact content: summary plus desired values (secrets only as their sha256). */
export function planDigest(changes: Change[]): string {
  return sha(
    stable(
      changes.map((c) => ({
        op: c.op,
        kind: c.kind,
        name: c.name,
        desired: c.desired ? viewed(c.kind, hashSecrets(c.kind, c.desired)) : null,
      })),
    ),
  );
}
function hashSecrets(kind: Kind, d: Item): Item {
  const w = adapter(kind).writeOnly ?? [];
  return Object.fromEntries(
    Object.entries(d).map(([k, v]) => [k, w.includes(k) ? sha(stable(v)) : v]),
  ) as Item;
}
