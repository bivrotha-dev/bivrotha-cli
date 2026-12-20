import type { Item } from "./kinds/_lib.ts";

/**
 * AJ-7: an audience that reads another is written with `{"type":"audience","name":"staff"}` in the
 * config file; the API wants the id. The names are resolved to ids before the call, and the audiences
 * of the file are applied with the ones they read first.
 */

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);

/** The audience rules that name their audience (no `id` yet), anywhere in a definition. */
function nameLeaves(v: unknown, out: Json[] = []): Json[] {
  if (Array.isArray(v)) for (const x of v) nameLeaves(x, out);
  else if (isObj(v)) {
    if (v.type === "audience" && typeof v.name === "string" && v.id === undefined) out.push(v);
    else for (const x of Object.values(v)) nameLeaves(x, out);
  }
  return out;
}

/** The audience names a desired item reads. */
export const readsOf = (d: Item): string[] => [
  ...new Set(nameLeaves(d.definition).map((l) => String(l.name))),
];

/** True when the item still names an audience it has no id for. */
export const hasNameRefs = (d: Item) => readsOf(d).length > 0;

/**
 * `d` with each named audience rule turned into `{type, id, member?}`. `ids` maps a name to the id of
 * the audience; a name it does not know is left as written (`unresolved` lists those names).
 */
export function resolveNames(d: Item, ids: ReadonlyMap<string, string>) {
  const unresolved: string[] = [];
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (!isObj(v)) return v;
    if (v.type === "audience" && typeof v.name === "string" && v.id === undefined) {
      const id = ids.get(v.name);
      if (!id) {
        unresolved.push(v.name);
        return v;
      }
      const { name: _n, ...rest } = v;
      return { ...rest, id };
    }
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
  };
  return { item: { ...d, definition: walk(d.definition) } as Item, unresolved };
}

/**
 * The items of the file with every audience after the ones it reads (a name that is not in the file
 * is an audience the organisation has already). A loop is an error naming the chain.
 */
export function orderAudiences(items: Item[]): Item[] {
  const byName = new Map(items.map((i) => [i.name, i]));
  const out: Item[] = [];
  const done = new Set<string>();
  const visit = (i: Item, trail: string[]) => {
    if (done.has(i.name)) return;
    if (trail.includes(i.name))
      throw new Error(`audiences read each other: ${[...trail, i.name].join(" -> ")}`);
    for (const r of readsOf(i)) {
      const dep = byName.get(r);
      if (dep) visit(dep, [...trail, i.name]);
    }
    done.add(i.name);
    out.push(i);
  };
  for (const i of items) visit(i, []);
  return out;
}

/**
 * What `plan` compares: the file's audiences in reading order, with the names of audiences that
 * already exist turned into their ids (so a file that is in sync shows no change). A name that is
 * neither in the file nor live is an error listing every such audience and name, raised before any
 * write.
 *
 * Exception to the apply seam rule (sdk/cli/src/apply holds new files only): plan.ts calls this for
 * the audiences kind and kinds/audiences.ts resolves names at write time; the kind registry has no
 * hook for ordering or name resolution, so a new file alone cannot reach either.
 */
export function arrangeAudiences(desired: Item[], live: Item[]): Item[] {
  const ids = new Map(live.flatMap((l) => (l.id ? [[String(l.name), String(l.id)] as const] : [])));
  const inFile = new Set(desired.map((d) => String(d.name)));
  const arranged = orderAudiences(desired).map((d) => ({ d, ...resolveNames(d, ids) }));
  const missing = arranged.flatMap(({ d, unresolved }) => {
    const gone = [...new Set(unresolved.filter((n) => !inFile.has(n)))];
    return gone.length ? [`"${d.name}": ${gone.map((n) => `"${n}"`).join(", ")}`] : [];
  });
  if (missing.length)
    throw new Error(
      `audiences read an audience that is neither in the file nor live: ${missing.join("; ")}`,
    );
  return arranged.map((a) => a.item);
}
