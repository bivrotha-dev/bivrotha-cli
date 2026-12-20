import { type Adapter, byName, enc, type Item, rowsOf, traitPut, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 200;

// PRO-11: counters and aggregates over events, returned on the profile.
export const kind = {
  key: byName,
  compare: [
    "event",
    "where",
    "field",
    "agg",
    "windowDays",
    "unit",
    "groupKind",
    "aspects",
    "notify",
  ],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "computed-traits")).map((r) => ({
      ...without(r as Item, "property"),
      name: String(r.name),
      ...(r.property !== undefined ? { field: r.property } : {}),
    }));
  },
  create: traitPut,
  update: traitPut,
  remove: async (ctx, l) => void (await ctx.call("DELETE", `computed-traits?name=${enc(l.name)}`)),
} satisfies Adapter;

/** JSON Schema of the `computedTraits` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Computed traits (PRO-11): counters and aggregates over events, returned in the profile's `computed` section; or (PF-120) a completeness set, the share of a list of aspects a person has an answer for, returned in the `completeness` section.",
  items: {
    oneOf: [
      {
        type: "object",
        required: ["name", "agg", "aspects"],
        additionalProperties: false,
        description:
          "A completeness set (PF-120): scores 0..1 the share of these aspects the person has an answer for (a value, or marked unknown).",
        properties: {
          name: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" },
          agg: { const: "completeness" },
          aspects: {
            type: "array",
            minItems: 1,
            maxItems: 50,
            items: { type: "string", minLength: 1, maxLength: 128 },
          },
        },
      },
      {
        type: "object",
        required: ["name", "event", "agg", "windowDays"],
        additionalProperties: false,
        properties: {
          name: {
            type: "string",
            pattern: "^[a-z][a-z0-9_]{0,63}$",
          },
          event: {
            type: "string",
            minLength: 1,
            maxLength: 128,
          },
          where: {
            type: "array",
            maxItems: 20,
            items: {
              type: "object",
              required: ["path", "op"],
              properties: {
                path: {
                  type: "string",
                  minLength: 1,
                  maxLength: 256,
                },
                op: {
                  enum: ["eq", "ne", "gt", "gte", "lt", "lte", "contains", "exists"],
                },
                value: {},
              },
            },
          },
          field: {
            type: "string",
            minLength: 1,
            maxLength: 256,
            description:
              "Event field the aggregate reads; required unless agg is count or last_at.",
          },
          agg: {
            enum: [
              "count",
              "sum",
              "avg",
              "min",
              "max",
              "first",
              "last",
              "unique_count",
              "last_at",
              "most_frequent",
            ],
          },
          windowDays: {
            type: "integer",
            minimum: 1,
            maximum: 366,
          },
          unit: {
            enum: ["person", "group"],
            description: "What is evaluated: a person (default) or a group of groupKind (MK-4).",
          },
          groupKind: {
            type: "string",
            pattern: "^[a-z][a-z0-9_]{0,31}$",
            description: "The kind of group; required when unit is group.",
          },
          notify: {
            type: "array",
            maxItems: 8,
            description:
              "PF-107: thresholds at which the trait writes a computed_crossed change: [{op: gte | lte, value}]. A number aggregate only.",
            items: {
              type: "object",
              required: ["op", "value"],
              additionalProperties: false,
              properties: {
                op: { enum: ["gte", "lte"] },
                value: { type: "number" },
              },
            },
          },
        },
      },
    ],
  },
};
