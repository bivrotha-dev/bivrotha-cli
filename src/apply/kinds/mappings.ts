import { type Adapter, type Ctx, enc, type Item, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 286;

const keyOf = (i: Record<string, unknown>) => `${String(i.eventName)}:${String(i.sourcePath)}`;

const body = (d: Item) => ({
  eventName: d.eventName,
  sourcePath: d.sourcePath,
  taxonomyNodeId: d.taxonomyNodeId,
  weight: d.weight ?? 1,
});
const put = async (ctx: Ctx, d: Item) => void (await ctx.call("PUT", "mappings", body(d)));

// EV-14, MK-6: which taxonomy node an event field maps to, identified by event and source path (a JSON
// pointer such as /category). The file manages the plain one-to-one mapping; a rule with a `match`
// or a value map is made with PUT /mappings/bulk and is neither listed nor removed here. One list
// call per event the file names (the API lists by event). DELETE /mappings removes the field's
// mapping, so --prune of a listed event does too.
export const kind = {
  key: keyOf,
  label: keyOf,
  compare: ["taxonomyNodeId", "weight"],
  async list(ctx, desired) {
    const out: Item[] = [];
    // an export has no file: GET /mappings without an event lists every event's
    const events = desired.length ? [...new Set(desired.map((d) => String(d.eventName)))] : [""];
    for (const e of events) {
      for (const r of rowsOf(await ctx.call("GET", e ? `mappings?event=${enc(e)}` : "mappings")))
        if (r.match === null || r.match === undefined) out.push({ ...r, name: keyOf(r) });
    }
    return out;
  },
  // the API's default weight is 1
  view: (d) => ({ ...d, weight: d.weight ?? 1 }),
  create: put,
  update: put,
  remove: async (ctx, l) =>
    void (await ctx.call(
      "DELETE",
      `mappings?event=${enc(String(l.eventName))}&sourcePath=${enc(String(l.sourcePath))}`,
    )),
} satisfies Adapter;

/** JSON Schema of the `mappings` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Event-field to taxonomy mappings, identified by `eventName:sourcePath`. PUT /mappings upserts; --prune deletes the mapping of a field (DELETE /mappings) for the events the file names. A mapping with a `match` rule or a value map is not managed here.",
  items: {
    type: "object",
    required: ["eventName", "sourcePath", "taxonomyNodeId"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        description: "Display name in the plan; defaults to `eventName:sourcePath`.",
      },
      eventName: { type: "string", minLength: 1, maxLength: 128 },
      sourcePath: {
        type: "string",
        pattern: "^(/[^/]+)+$",
        description: "JSON pointer, e.g. /category.",
      },
      taxonomyNodeId: { type: "string", minLength: 1 },
      weight: { type: "number", minimum: 0, maximum: 1, default: 1 },
    },
  },
};
