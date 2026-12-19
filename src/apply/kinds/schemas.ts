import { type Adapter, byName, enc, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 50;

// Schemas are keyed by event name and upserted with PUT.
export const kind = {
  key: byName,
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "schemas")).map((r) => ({
      ...r,
      name: String(r.name ?? r.eventName ?? r.id),
    }));
  },
  create: async (ctx, d) => void (await ctx.call("PUT", "schemas", { ...d, eventName: d.name })),
  update: async (ctx, d) => void (await ctx.call("PUT", "schemas", { ...d, eventName: d.name })),
  remove: async (ctx, l) => void (await ctx.call("DELETE", `schemas?event=${enc(l.name)}`)),
} satisfies Adapter;

/** JSON Schema of the `schemas` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  items: {
    type: "object",
    required: ["name"],
    description: "Event schemas; name is the event name.",
    properties: {
      name: {
        $ref: "#/$defs/name",
      },
      jsonSchema: {
        $ref: "#/$defs/json",
      },
      version: {
        type: "string",
      },
    },
  },
};
