import { type Adapter, byName, enc, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 130;

// REC-4: named recommendation slots (catalog + strategy + rules + experiment flag).
export const kind = {
  key: byName,
  compare: ["catalog", "strategy", "filters", "rules", "limit", "flagKey", "variantStrategies"],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "catalogs/slots")).map((r) => ({
      ...r,
      name: String(r.name),
    }));
  },
  // PUT upserts by name.
  create: async (ctx, d) => void (await ctx.call("PUT", "catalogs/slots", d)),
  update: async (ctx, d) => void (await ctx.call("PUT", "catalogs/slots", d)),
  remove: async (ctx, l) => void (await ctx.call("DELETE", `catalogs/slots?name=${enc(l.name)}`)),
} satisfies Adapter;

/** JSON Schema of the `recommendationSlots` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Recommendation slots (REC-4): PUT /catalogs/slots upserts by name. A flagKey binds an experiment: its variants pick the strategy (variantStrategies).",
  items: {
    type: "object",
    required: ["name", "catalog"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        pattern: "^[a-z0-9][a-z0-9_-]{0,63}$",
      },
      catalog: {
        type: "string",
        pattern: "^[a-z0-9][a-z0-9_-]{0,63}$",
      },
      strategy: {
        type: "string",
        enum: [
          "for_you",
          "similar",
          "bought_together",
          "viewed_together",
          "trending",
          "new_for_you",
          "recently_viewed",
          "popular_in_segment",
          "back_in_stock",
          "price_dropped",
          "popular",
          "newest",
        ],
      },
      filters: {
        type: "object",
        description:
          "The slot's default filters (docs/recommendations.md, section 6): priceMin, priceMax, currency, categories, brands, owners, locale, attributes, inStock, excludeSeen, excludePurchased, excludeIds, knownOnly.",
        properties: {
          knownOnly: {
            type: "boolean",
            description:
              "Re-rank mode: drop candidate ids the catalog does not hold and list them in removed with reason unknown. Default false.",
          },
        },
      },
      rules: {
        type: "object",
        description:
          'Business rules: pin, boost, bury, diversity. A boost or bury entry is {field, value, weight} and may carry op: eq (default), lt or gt; lt and gt compare numerically on the fields sell_score, price and stock, e.g. bury [{field: sell_score, op: lt, value: "0.2", weight: 0.6}].',
      },
      limit: {
        type: "integer",
        minimum: 1,
        maximum: 100,
      },
      flagKey: {
        type: ["string", "null"],
        pattern: "^[a-z][a-z0-9_.-]{0,63}$",
      },
      variantStrategies: {
        type: "object",
        additionalProperties: {
          type: "string",
          enum: [
            "for_you",
            "similar",
            "bought_together",
            "viewed_together",
            "trending",
            "new_for_you",
            "recently_viewed",
            "popular_in_segment",
            "back_in_stock",
            "price_dropped",
            "popular",
            "newest",
          ],
        },
      },
    },
  },
};
