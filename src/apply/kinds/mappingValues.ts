import { type Adapter, byName, enc, type Ctx, type Item } from "./_lib.ts";

/** Position in the apply order (after the properties and schemas the events come from). */
export const order = 265;

const PER_CALL = 5000;

const query = (d: { eventName?: unknown; field: unknown }) =>
  `field=${enc(String(d.field))}${d.eventName ? `&eventName=${enc(String(d.eventName))}` : ""}`;

/** Every entry of one field, paged through GET /mappings/values. */
const live = async (ctx: Ctx, d: Item): Promise<Record<string, string>> => {
  const map: Record<string, string> = {};
  let cursor = "";
  for (;;) {
    const j = (await ctx.call(
      "GET",
      `mappings/values?${query(d)}&limit=1000${cursor ? `&cursor=${enc(cursor)}` : ""}`,
    )) as { items?: { value: string; node: string }[]; nextCursor?: string | null } | null;
    for (const r of j?.items ?? []) map[r.value] = r.node;
    if (!j?.nextCursor) return map;
    cursor = j.nextCursor;
  }
};

/** The field's map as the file declares it: sent whole, chunked at the per-call limit. */
const save = async (ctx: Ctx, d: Item, drop: string[] = []) => {
  const base = { ...(d.eventName ? { eventName: d.eventName } : {}), field: d.field };
  const entries = [
    ...Object.entries((d.map ?? {}) as Record<string, string>),
    ...drop.map((v): [string, null] => [v, null]),
  ];
  for (let at = 0; at < Math.max(entries.length, 1); at += PER_CALL)
    await ctx.call("PUT", "mappings/values", {
      ...base,
      map: Object.fromEntries(entries.slice(at, at + PER_CALL)),
      // the first call of a declared map replaces what the field held, the later ones add to it
      mode: at === 0 && drop.length === 0 ? "replace" : "merge",
    });
};

// MK-52: your own values of a field (an event attribute or a catalog item's category or brand) mapped
// to taxonomy nodes; one item per field, the map is the whole truth for it.
export const kind = {
  key: byName,
  compare: ["map"],
  async list(ctx, desired) {
    const out: Item[] = [];
    for (const d of desired) {
      const map = await live(ctx, d);
      if (Object.keys(map).length)
        out.push({
          name: d.name,
          ...(d.eventName ? { eventName: d.eventName } : {}),
          field: d.field,
          map,
        });
    }
    return out;
  },
  create: (ctx, d) => save(ctx, d),
  update: (ctx, d) => save(ctx, d),
  // --prune removes every entry of a field the file no longer declares
  remove: async (ctx, l) =>
    save(ctx, { ...l, map: {} }, Object.keys(l.map as Record<string, string>)),
} satisfies Adapter;

/** JSON Schema of the `mappingValues` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Value maps (MK-52): your values of one field mapped to public taxonomy nodes, up to 5000 per field. The map replaces what the field holds. A field is an attribute of an event name (eventName + field) or a catalog item's category or brand (no eventName).",
  items: {
    type: "object",
    required: ["name", "field", "map"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 128 },
      eventName: { type: "string", pattern: "^[a-z][a-z0-9_.]{0,127}$" },
      field: {
        type: "string",
        minLength: 1,
        maxLength: 200,
        description:
          "category, or a JSON pointer such as /product/type; with no eventName: category or brand.",
      },
      map: {
        type: "object",
        maxProperties: 5000,
        additionalProperties: { type: "string", minLength: 1, maxLength: 200 },
        description: "Your value to a taxonomy node id (GET /taxonomy).",
      },
    },
  },
};
