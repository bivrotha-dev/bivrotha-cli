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
    "timeoutMs",
    "flagKey",
    "variantStrategies",
    "fallbacks",
    "minItems",
    "topUp",
    "paging",
    "mix",
    "attribution",
    "goals",
    "primaryGoal",
    "variants",
    "links",
    "sponsored",
    "exposure",
    "similarity",
  ],
  // The API fills these defaults; without them a partial attribution or a goal with no match shows drift.
  view: (d) => ({
    ...d,
    ...(d.attribution && typeof d.attribution === "object"
      ? { attribution: { clickWindowDays: 7, viewWindowDays: 1, ...d.attribution } }
      : {}),
    ...(Array.isArray(d.goals)
      ? { goals: d.goals.map((g) => ({ match: "item", ...(g as object) })) }
      : {}),
  }),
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
  "from_followed",
  "ending_soon",
  "more_from_owner",
  "bundle_with",
  "upcoming",
  "upcoming_for_you",
  "visually_similar",
  "complements",
  "saved_search_matches",
  "next_best",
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
/** What a variant may name as its strategy: a strategy, or `none` (show nothing: a holdout). */
const VARIANT_STRATEGIES = [...STRATEGIES, "none"];

/** JSON Schema of the `recommendationSlots` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Recommendation slots (REC-4): PUT /catalogs/slots upserts by name. A flagKey binds an experiment: `variants` holds the configuration of each of its variants (strategy, filters, rules, limit, ...; strategy none shows nothing). variantStrategies is the deprecated form that only sets the strategy.",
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
          "The slot's default filters (docs/recommendations.md, section 6): priceMin, priceMax, currency, categories, brands, owners (at most 1000), locale, attributes, conditions, sizes (with sizeSystem), colors, materials, departments, genders, inStock, excludeSeen, excludeAnchors, excludePurchased, excludeIds, knownOnly, strict, excludeOwners (at most 1000), kinds (fixed, auction, drop, group_buy, show), includeFlagged (default false: flagged items are left out), endsWithinHours and startsWithinHours (1 to 720; the windows of ending_soon and upcoming), displayCurrency (convert; not with currency), minDropPercent (0 to 100), withinDays (1 to 365) and channels (at most 20 channel slugs: keep items with an available listing on one of them, and return the matching `offer`; MK-72).",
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
          "Business rules: pin, boost, bury, diversity, affinity, statedPreference, networkInterests, explore, fatigue, collapse. diversity (one {field, max, minGap} or a list of up to 5: max is a hard cap per value, minGap keeps that many items between two of one value), explore ({share: 0 to 0.5}: that share of the list is catalog items the strategy did not rank, flagged exploration). A boost or bury entry is {field, weight} with one matcher: value, values (any of up to 100), range {gte, gt, lte, lt} or decay (a half-life from 1h to 365d on createdAt, updatedAt or restockedAt, e.g. 14d), and may carry op with value: eq (default), lt, lte, gt or gte; the four comparisons are numeric and take the fields sell_score, price, stock, riskScore, ownerRating, attributes.<key> and owner.<key>, e.g. bury [{field: sell_score, op: lt, value: \"0.2\", weight: 0.6}]. A rule field is id, brand, category, owner, locale, currency, condition, size, sizeSystem, color, material, department, gender, groupId or attributes.<key>. A range takes numbers on price, previousPrice, referencePrice, priceVsReference, stock, sell_score, riskScore, ownerRating and numeric attributes.<key>, and times (RFC 3339 or unix seconds) on createdAt, updatedAt and restockedAt, e.g. boost [{field: priceVsReference, range: {lte: 0.8}, weight: 0.5}]; add currency with a price field. affinity {price, condition} (0 to 1, defaults 0.4 and 0.2) lifts the price band and condition the person tends to pick; statedPreference {weight 0 to 5, default 0.5, perField} sets the lift of the stated brand and size; networkInterests: false keeps the network's interests out of this slot's ranking. rules.collapse is groupId (the default: one item per variation group) or none.",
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
      timeoutMs: {
        type: ["integer", "null"],
        minimum: 20,
        maximum: 5000,
        description:
          "Default timeoutMs of calls to the slot, in ms (docs/recommendations.md, Latency): past it the edge answers the best non-personal list with fallback deadline. A request's own timeoutMs wins; null is no deadline.",
      },
      flagKey: {
        type: ["string", "null"],
        pattern: "^[a-z][a-z0-9_.-]{0,63}$",
      },
      variantStrategies: {
        type: "object",
        deprecated: true,
        description:
          "Deprecated: send `variants`. Flag variant key -> strategy; read as variants.<key>.strategy. Sending both for one key with different strategies is a 400.",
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
      attribution: {
        type: "object",
        description:
          "How long after a click or a view a purchase still counts for the slot, with no recommendation_converted event (docs/recommendations.md, section 8): clickWindowDays 1 to 30 (default 7), viewWindowDays 0 to 30 (default 1; 0 turns view-through off).",
        additionalProperties: false,
        properties: {
          clickWindowDays: { type: "integer", minimum: 1, maximum: 30 },
          viewWindowDays: { type: "integer", minimum: 0, maximum: 30 },
        },
      },
      goals: {
        type: "array",
        maxItems: 10,
        description:
          "Events that count as a conversion of this slot besides a purchase, each reported as its own rate. match item: the event names an item the person clicked or saw in this slot; match owner: its ownerId, owner or seller_id is the owner of one. page_view, $-prefixed events, purchase and click cannot be a goal.",
        items: {
          type: "object",
          required: ["event"],
          additionalProperties: false,
          properties: {
            event: { type: "string", minLength: 1, maxLength: 120 },
            match: { type: "string", enum: ["item", "owner"], default: "item" },
          },
        },
      },
      primaryGoal: {
        type: "string",
        minLength: 1,
        maxLength: 120,
        description:
          "The goal the report's lift is computed on: click (default), purchase or the event of one of the goals.",
      },
      variants: {
        type: "object",
        description:
          "Per flag variant (RC-85): what that arm changes in the slot. A variant sets only the fields it changes; filters and rules replace key by key (an empty list switches the slot's own list off). strategy none is a holdout: the subject gets no items and the answer says so.",
        additionalProperties: {
          type: "object",
          additionalProperties: false,
          properties: {
            strategy: { type: "string", enum: VARIANT_STRATEGIES },
            filters: { type: "object" },
            rules: { type: "object" },
            preferences: { type: "object" },
            weights: { type: "object" },
            limit: { type: "integer", minimum: 1, maximum: 100 },
          },
        },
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
      exposure: {
        type: "object",
        additionalProperties: false,
        required: ["field"],
        description:
          "Exposure rule (RC-55). Impressions per owner or brand are counted from recommendation_shown events. A value at or above maxShare of today's impressions in the slot (once it has minSample, default 1000) is moved behind the others, never removed; explore reserves round(share x limit) positions (at least 1 from limit 5), spread from position 3, for the newest items whose value was shown fewer than belowShown times in the last windowDays days (default 7); they are marked exploration. The answer's `exposure` says what it did (docs/recommendations.md, Exposure and fairness).",
        properties: {
          field: { enum: ["owner", "brand"] },
          maxShare: { type: "number", exclusiveMinimum: 0, maximum: 1 },
          minSample: { type: "integer", minimum: 0 },
          explore: {
            type: "object",
            additionalProperties: false,
            required: ["share", "belowShown"],
            properties: {
              share: { type: "number", exclusiveMinimum: 0, maximum: 0.5 },
              belowShown: { type: "integer", minimum: 1 },
              windowDays: { type: "integer", minimum: 1, maximum: 90 },
            },
          },
        },
      },
      sponsored: {
        type: "object",
        additionalProperties: false,
        description:
          "Where the sponsored candidates a recommend request sends are placed in this slot (RC-69). The request brings the candidates; the slot says where they go and how relevant they must be. An item placed is marked sponsored and must be labelled where you show it.",
        properties: {
          positions: {
            type: "array",
            minItems: 1,
            maxItems: 10,
            uniqueItems: true,
            items: { type: "integer", minimum: 1 },
            description: "1-based places in the answer, each at most the slot's limit.",
          },
          minRelevance: { type: "number", minimum: 0, maximum: 1, description: "Default 0.3." },
          max: {
            type: "integer",
            minimum: 1,
            maximum: 10,
            description: "At most this many are placed (default: all positions).",
          },
        },
      },
      similarity: {
        type: "object",
        additionalProperties: false,
        description:
          "Tunes the similar strategy (RC-61): weights {field: -1..5} (taxonomy, category, brand, owner, price, attributes, department, gender, size, condition, color, material, attributes.<key>; negative is a penalty; unnamed fields keep their defaults), mustMatch [fields a candidate must share with the anchor; size compares through the size conversion table], priceScale (default 2). A request's own similarity wins. {} clears it.",
        properties: {
          weights: {
            type: "object",
            maxProperties: 20,
            additionalProperties: { type: "number", minimum: -1, maximum: 5 },
          },
          mustMatch: {
            type: "array",
            maxItems: 10,
            items: { type: "string", minLength: 1, maxLength: 64 },
          },
          priceScale: { type: "number", exclusiveMinimum: 1, maximum: 1000 },
        },
      },
      links: {
        description:
          "Default of a recommend request's `links` (RC-91): every item gets a clickUrl (and imageUrl) that records the click and goes to the item, or to a similar one when it has sold. true is the defaults. Server callers only; a request's own links win and `links: false` turns it off.",
        oneOf: [
          { type: "boolean" },
          {
            type: "object",
            additionalProperties: false,
            properties: {
              onUnavailable: { enum: ["similar", "original"] },
              fallbackUrl: { type: "string", pattern: "^https://" },
              ttlDays: { type: "integer", minimum: 1, maximum: 90 },
              image: { type: "boolean" },
            },
          },
        ],
      },
    },
  },
};
