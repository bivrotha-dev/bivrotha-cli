import type { Adapter, Ctx, Item } from "./_lib.ts";

/** Position in the apply order (after the lookalike settings and seeds). A new kind picks a free number. */
export const order = 152;

/** The one document of the org: GET and PUT /lookalike/url-map answer and take `{ rules }`. */
const read = async (ctx: Ctx) =>
  ((await ctx.call("GET", "lookalike/url-map")) ?? { rules: [] }) as { rules?: unknown[] };

const put = async (ctx: Ctx, d: Item) =>
  void (await ctx.call("PUT", "lookalike/url-map", { orgId: ctx.org, rules: d.rules ?? [] }));

// RC-98: the URL map that turns a landing URL into a category, an item or an owner, one document per
// org. The file states the whole map (PUT replaces it), so an empty list removes it.
export const kind = {
  singleton: true,
  key: () => "default",
  label: () => "default",
  compare: ["rules"],
  async list(ctx) {
    const live = await read(ctx);
    // an org with no map has no document: the file's `rules: []` is then already in place
    return live.rules?.length ? [{ name: "default", rules: live.rules }] : [];
  },
  create: put,
  update: put,
  remove: async (ctx) =>
    void (await ctx.call("PUT", "lookalike/url-map", { orgId: ctx.org, rules: [] })),
} satisfies Adapter;

/** JSON Schema of the `lookalikeUrlMap` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  additionalProperties: false,
  description:
    "The org's URL map for lookalike landing pages (PUT /lookalike/url-map): at most 200 rules, the first that matches a landing URL wins. A pattern is a path of literal segments, the captures {category}, {itemId} and {owner} (once each) and a final * for the rest; or give a fixed category instead of {category}. An empty list removes the map.",
  required: ["rules"],
  properties: {
    rules: {
      type: "array",
      maxItems: 200,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["pattern"],
        properties: {
          pattern: { type: "string", minLength: 1, maxLength: 512, pattern: "^/" },
          category: { type: "string", minLength: 1, maxLength: 256 },
        },
      },
    },
  },
};
