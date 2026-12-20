import { type Adapter, byName, enc, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 130;

// REC-4: named recommendation slots (catalog + strategy + rules + experiment flag).
export const kind = {
  after: ["catalog"],
  key: byName,
  compare: [
    "catalog",
    "strategy",
    "filters",
    "rules",
    "preferences",
    "limit",
    "flagKey",
    "variantStrategies",
    "fallbacks",
    "minItems",
    "topUp",
    "paging",
    "mix",
  ],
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

/** The strategies a slot or an experiment arm may name: the app's STRATEGIES (a parity test keeps them equal). */
const STRATEGIES = [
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
  "recently_updated",
  "lookalike",
];

/** The strategies `fallbacks` may name (the app's FALLBACK_STRATEGIES). */
const FALLBACK_STRATEGIES = [
  "trending",
  "popular",
  "newest",
  "popular_in_segment",
  "back_in_stock",
  "price_dropped",
];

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
        enum: STRATEGIES,
      },
      filters: {
        type: "object",
        description:
          "The slot's default filters (docs/recommendations.md, section 6): priceMin, priceMax, currency, categories, brands, owners (at most 1000), locale, attributes, inStock, excludeSeen, excludePurchased, excludeIds, knownOnly, strict.",
        properties: {
          strict: {
            type: "boolean",
            description: "The same switch as knownOnly (knownOnly wins when both are set).",
          },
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
      preferences: {
        type: "object",
        description:
          "Rules for stated preference keys (docs/recommendations.md, Which stated preferences rank): {<key>: {mode: off|lift|filter, weight}}. brand and size lift 0.5 by default; category, condition, price_band and locale are off; a custom key needs `match` on its preferenceDefinitions entry. A request's own preferences win per key.",
        propertyNames: { pattern: "^[a-z][a-z0-9_]{0,63}$" },
        additionalProperties: {
          type: "object",
          required: ["mode"],
          additionalProperties: false,
          properties: {
            mode: { enum: ["off", "lift", "filter"] },
            weight: { type: "number", minimum: 0, maximum: 5 },
          },
        },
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
          enum: STRATEGIES,
        },
      },
      fallbacks: {
        type: "array",
        maxItems: 5,
        items: { type: "string", enum: FALLBACK_STRATEGIES },
        description:
          "Non-personal strategies tried in order when the slot's strategy finds nothing; [] tries none. Absent: trending, popular, newest. A request's own fallbacks win (docs/recommendations.md, section 5).",
      },
      minItems: {
        type: "integer",
        minimum: 0,
        maximum: 100,
        description:
          "At most limit. Fewer items than this answers items [] with fallback below_min. A request's own minItems wins.",
      },
      topUp: {
        type: "boolean",
        description:
          "true fills a list shorter than limit from the fallbacks; each added item is marked fallback: true. A request's own topUp wins.",
      },
      paging: {
        type: "boolean",
        description:
          "true stores the ranked list of every first call (up to 1000 items) so nextCursor pages through it. A request's own paging wins (docs/recommendations.md, Paging).",
      },
      mix: {
        type: "array",
        minItems: 2,
        maxItems: 5,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["strategy", "share"],
          properties: {
            strategy: { type: "string", enum: STRATEGIES },
            share: { type: "number", exclusiveMinimum: 0 },
            itemId: { type: "string" },
            itemIds: { type: "array", maxItems: 50, items: { type: "string" } },
            segmentId: { type: "string" },
          },
        },
        description:
          "2 to 5 weighted strategies interleaved into one list; replaces strategy as the slot's default. A flag variant that maps to a strategy replaces the mix. A request's own strategy or mix wins (docs/recommendations.md, Blending strategies).",
      },
    },
  },
};
