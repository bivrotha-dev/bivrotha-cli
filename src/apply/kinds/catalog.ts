import { type Adapter, byName, enc, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 120;

// Section 8: catalog definitions (item fields, feeds) as config.
export const kind = {
  key: byName,
  compare: ["description", "vector"],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "catalogs")).map((r) => {
      // the API adds a coverage count to the declared vector space: it is not config
      const { coverage: _, ...vector } = (r.vector ?? {}) as Record<string, unknown>;
      return { ...r, name: String(r.name), vector: r.vector ? vector : undefined };
    });
  },
  // PUT upserts by name.
  create: async (ctx, d) =>
    void (await ctx.call("PUT", "catalogs", {
      name: d.name,
      description: d.description ?? "",
      ...(d.vector ? { vector: d.vector } : {}),
    })),
  // PUT without `vector` keeps the declaration, so a vector removed from config is a DELETE of
  // the declaration and its vectors (the items stay); dropping it from config is the same as asking.
  update: async (ctx, d, live) => {
    await ctx.call("PUT", "catalogs", {
      name: d.name,
      description: d.description ?? "",
      ...(d.vector ? { vector: d.vector } : {}),
    });
    if (!d.vector && live.vector) await ctx.call("DELETE", `catalogs/vectors?name=${enc(d.name)}`);
  },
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
      vector: {
        type: "object",
        description:
          "Item vector space (MK-40): your own embeddings, sent as `vector` on catalog items. Changing it while items hold vectors is refused (409 vector_declared).",
        required: ["name", "dimensions", "metric"],
        additionalProperties: false,
        properties: {
          name: { type: "string", pattern: "^[a-z0-9][a-z0-9_-]{0,63}$" },
          dimensions: { type: "integer", minimum: 8, maximum: 1024 },
          metric: { type: "string", enum: ["cosine", "dot", "l2"] },
        },
      },
    },
  },
};
