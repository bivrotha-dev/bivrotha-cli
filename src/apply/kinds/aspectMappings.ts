import { type Adapter, enc, rowsOf } from "./_lib.ts";

/** Position in the apply order: after custom aspects, before anything that sends events. */
export const order = 296;

// PF-52: stored field-to-aspect mappings. An item has no `name` of its own: it is named
// `<event>:<sourcePath>:<aspect>` (the kind's label), so one field can feed several aspects and one
// aspect can be fed by several events. `event` is an event name or `*`; the same PUT replaces a mapping.
const FIELDS = ["event", "sourcePath", "aspect", "valueMap", "unit"] as const;

type K = Record<string, unknown>;
const nameOf = (d: K) => `${String(d.event)}:${String(d.sourcePath)}:${String(d.aspect)}`;
const sortedMap = (m: unknown): Record<string, string> | null => {
  if (!m || typeof m !== "object") return null;
  const e = Object.entries(m as Record<string, string>).sort(([a], [b]) => a.localeCompare(b));
  return e.length ? Object.fromEntries(e) : null;
};
/** The API's defaults filled in and the map in key order, so YAML and live compare equal. */
const view = (d: K): K => ({
  event: d.event,
  sourcePath: d.sourcePath,
  aspect: d.aspect,
  valueMap: sortedMap(d.valueMap),
  unit: d.unit ?? null,
});

export const kind = {
  // three fields make the identity: the name the YAML gives is only a label
  key: (i) => nameOf(i),
  label: (raw) => nameOf(raw),
  check(raw) {
    for (const f of ["event", "sourcePath", "aspect"])
      if (typeof raw[f] !== "string" || !raw[f])
        throw new Error(`aspectMappings: ${f} is required (a string)`);
  },
  compare: [...FIELDS],
  async list(ctx) {
    const items: K[] = [];
    let cursor: string | undefined;
    do {
      const j = (await ctx.call(
        "GET",
        `aspects/mappings?limit=100${cursor ? `&cursor=${enc(cursor)}` : ""}`,
      )) as { items?: unknown[]; nextCursor?: string | null } | null;
      items.push(...rowsOf(j?.items ?? []));
      cursor = j?.nextCursor ?? undefined;
    } while (cursor);
    return items.map((r) => ({ ...view(r), name: nameOf(r) }));
  },
  view: (d) => ({ ...view(d), name: nameOf(d) }),
  create: async (ctx, d) => void (await ctx.call("PUT", "aspects/mappings", view(d))),
  update: async (ctx, d) => void (await ctx.call("PUT", "aspects/mappings", view(d))),
  remove: async (ctx, l) =>
    void (await ctx.call(
      "DELETE",
      `aspects/mappings?event=${enc(String(l.event))}&sourcePath=${enc(String(l.sourcePath))}&aspect=${enc(String(l.aspect))}`,
    )),
} satisfies Adapter;

/** JSON Schema of the `aspectMappings` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Which standard aspect each field of your events is (PF-52), so you keep your own field names: the engine reads the field at sourcePath of the event `event` (or of every event, `*`) as the aspect, turns its values through valueMap and converts numbers from unit. An aspect the event sends itself wins. Removing an item stops the mapping; values already on profiles stay. `bivrotha aspects suggest` proposes aspects for your fields.",
  items: {
    type: "object",
    required: ["event", "sourcePath", "aspect"],
    additionalProperties: false,
    properties: {
      event: { type: "string", minLength: 1, maxLength: 200, description: "An event name, or *." },
      sourcePath: {
        type: "string",
        maxLength: 500,
        pattern: "^(/[^/]+)+$",
        description: "JSON pointer of the field in the event's attributes, like /shipMode.",
      },
      aspect: { type: "string", minLength: 1, maxLength: 200, description: "An aspect key." },
      valueMap: {
        type: ["object", "null"],
        maxProperties: 500,
        additionalProperties: { type: "string", minLength: 1, maxLength: 200 },
        description: "Your value -> the aspect's enum value (enum and multi_enum aspects only).",
      },
      unit: {
        type: ["string", "null"],
        maxLength: 40,
        description: "The unit of your numbers (inch, lb, currency_minor, percent, ...).",
      },
    },
  },
} as const;
