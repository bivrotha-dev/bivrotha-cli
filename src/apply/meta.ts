import { type Adapter, type Ctx, enc, type Item, stable } from "./kinds/_lib.ts";

/**
 * Labels and descriptions on every kind (DX-67). An item of a kind with a `metaKind` may carry
 * `labels: {k: v}` and `description`; they are not part of the kind's own write but of
 * `PATCH /labels/{metaKind}/{id}` (API-11), which this file reads and writes.
 */

type Field = "labels" | "description";
const ALL: readonly Field[] = ["labels", "description"];

/** The fields of the kind that the labels route owns. */
export const metaFieldsOf = (a: Adapter): readonly Field[] =>
  a.metaKind ? (a.metaFields ?? ALL) : [];

/** The item without the fields the labels route owns, for the kind's own create and update. */
export function withoutMeta(a: Adapter, d: Item): Item {
  const fs = metaFieldsOf(a);
  if (!fs.some((f) => f in d)) return d;
  const o: Record<string, unknown> = { ...d };
  for (const f of fs) delete o[f];
  return o as Item;
}

/** The meta fields an item states (so the file names them: an absent field is left alone). */
export const statedMeta = (a: Adapter, d: Item | undefined): Field[] =>
  d ? metaFieldsOf(a).filter((f) => d[f] !== undefined) : [];

const pathOf = (a: Adapter, live: Item) =>
  `labels/${enc(String(a.metaKind))}/${enc(a.metaId?.(live) ?? String(live.id))}`;

/**
 * Puts the live labels and description on the live items the file states them for, so the plan
 * compares them (one GET per such item; items that state neither cost nothing).
 */
export async function attachMeta(
  ctx: Ctx,
  a: Adapter,
  desired: Item[],
  live: Item[],
): Promise<void> {
  if (!a.metaKind || !desired.length) return;
  const wanted = new Map<string, Field[]>();
  for (const d of desired) {
    const fs = statedMeta(a, d);
    if (!fs.length) continue;
    try {
      wanted.set(a.key(d), fs);
    } catch {
      // a property that this apply creates: nothing live to read yet
    }
  }
  for (const l of live) {
    let fs: Field[] | undefined;
    try {
      fs = wanted.get(a.key(l));
    } catch {
      continue;
    }
    if (!fs) continue;
    const cur = (await ctx.call("GET", pathOf(a, l))) as {
      labels?: Record<string, string>;
      description?: string | null;
    } | null;
    if (fs.includes("labels")) l.labels = cur?.labels ?? {};
    if (fs.includes("description")) l.description = cur?.description ?? null;
  }
}

/**
 * After a create or an update: sets the labels and description the file states when they differ.
 * `live` is the item as listed before an update; after a create it is looked up again, since the
 * kind's create answers nothing the id could be read from.
 */
export async function writeMeta(ctx: Ctx, a: Adapter, d: Item, live?: Item): Promise<void> {
  const fs = statedMeta(a, d);
  if (!a.metaKind || !fs.length) return;
  let at = live;
  // after a create there is no live row yet (an update's own row may be a stub without its id)
  if (!at || (at.id === undefined && !a.metaId)) {
    const key = a.key(d);
    at = (await a.list(ctx, [d])).find((l) => a.key(l) === key);
  }
  if (!at)
    throw new Error(
      `${a.metaKind}/${d.name}: not found after the write, so its ${fs.join(" and ")} cannot be set`,
    );
  const path = pathOf(a, at);
  const cur = (await ctx.call("GET", path)) as {
    labels?: Record<string, string>;
    description?: string | null;
  } | null;
  const patch: Record<string, unknown> = {};
  if (fs.includes("labels") && stable(cur?.labels ?? {}) !== stable(d.labels ?? {}))
    patch.labels = d.labels ?? {};
  if (fs.includes("description") && (cur?.description ?? null) !== (d.description ?? null))
    patch.description = d.description ?? null;
  if (Object.keys(patch).length) await ctx.call("PATCH", path, patch);
}
