import { type Adapter, byName, enc, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 120;

// Section 8: catalog definitions (item fields, feeds) as config.
export const kind = {
  key: byName,
  compare: ["description"],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "catalogs")).map((r) => ({ ...r, name: String(r.name) }));
  },
  // PUT upserts by name.
  create: async (ctx, d) =>
    void (await ctx.call("PUT", "catalogs", { name: d.name, description: d.description ?? "" })),
  update: async (ctx, d) =>
    void (await ctx.call("PUT", "catalogs", { name: d.name, description: d.description ?? "" })),
  remove: async (ctx, l) => void (await ctx.call("DELETE", `catalogs?name=${enc(l.name)}`)),
} satisfies Adapter;

/** JSON Schema of the `catalog` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Named recommendation catalogs (REC-4): PUT /catalogs upserts by name. Items and feeds are data, not config.",
  items: {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        pattern: "^[a-z0-9][a-z0-9_-]{0,63}$",
      },
      description: {
        type: "string",
        maxLength: 1000,
      },
    },
  },
};
