import { type Ctx, type Item, pid } from "./_lib.ts";

/** The property of an item that may or may not name one: its id, or null. */
export const optPid = (ctx: Ctx, d: Item): string | null =>
  d.propertyId || d.property ? pid(ctx, d) : null;

/**
 * Every row of a collection whose answer is paged (`nextCursor`): `field` names the array when the
 * answer is an object (`roles`), otherwise it is `items`, or the answer is the array itself.
 */
export async function allRows(
  ctx: Ctx,
  path: string,
  field = "items",
): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let cursor = "";
  for (let n = 0; n < 1000; n++) {
    const sep = path.includes("?") ? "&" : "?";
    const j = (await ctx.call("GET", `${path}${cursor ? `${sep}cursor=${encodeURIComponent(cursor)}` : ""}`)) as
      | Record<string, unknown>
      | Record<string, unknown>[]
      | null;
    if (Array.isArray(j)) return [...out, ...j];
    const rows = (j?.[field] ?? j?.items ?? []) as Record<string, unknown>[];
    out.push(...rows);
    const next = j?.nextCursor;
    if (typeof next !== "string" || !next) return out;
    cursor = next;
  }
  return out;
}

/** A JSON Schema property for the `labels` map every kind with an API-11 resource takes. */
export const LABELS_SCHEMA = {
  type: "object",
  description:
    "Labels (key -> value) of the resource, set through PATCH /labels/{kind}/{id}; the whole map is replaced, so a key the file leaves out is removed.",
  maxProperties: 50,
  additionalProperties: { type: "string", maxLength: 200 },
};
export const DESCRIPTION_SCHEMA = {
  type: ["string", "null"],
  maxLength: 2000,
  description: "Free text about the resource, set through PATCH /labels/{kind}/{id}.",
};
