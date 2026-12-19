import { type Adapter, enc, feedKey, rowsOf, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 140;

// REC-3/4: pull feeds keyed by catalog:url. A change replaces the feed (new hook token).
export const kind = {
  key: (i) => feedKey(i),
  label: (r) => feedKey(r),
  compare: ["format", "mode", "everyMinutes"],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "catalogs/feeds")).map((r) => ({
      ...r,
      name: feedKey(r),
    }));
  },
  create: async (ctx, d) => void (await ctx.call("POST", "catalogs/feeds", without(d, "name"))),
  async update(ctx, d, l) {
    await ctx.call("DELETE", `catalogs/feeds?id=${enc(String(l.id))}`);
    await ctx.call("POST", "catalogs/feeds", without(d, "name"));
  },
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `catalogs/feeds?id=${enc(String(l.id))}`)),
} satisfies Adapter;

/** JSON Schema of the `catalogFeeds` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Catalog pull feeds (REC-3), keyed by catalog and url. A change replaces the feed, which issues a new change-hook token.",
  items: {
    type: "object",
    required: ["catalog", "url", "format"],
    additionalProperties: false,
    properties: {
      catalog: {
        type: "string",
        pattern: "^[a-z0-9][a-z0-9_-]{0,63}$",
      },
      url: {
        type: "string",
        pattern: "^https://",
      },
      format: {
        type: "string",
        enum: ["json", "csv", "product_xml"],
      },
      mode: {
        type: "string",
        enum: ["replace", "upsert"],
      },
      everyMinutes: {
        type: "integer",
        minimum: 5,
        maximum: 10080,
      },
    },
  },
};
