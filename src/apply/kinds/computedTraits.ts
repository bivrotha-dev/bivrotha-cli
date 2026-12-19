import { type Adapter, byName, enc, type Item, rowsOf, traitPut, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 200;

// PRO-11: counters and aggregates over events, returned on the profile.
export const kind = {
  key: byName,
  compare: ["event", "where", "field", "agg", "windowDays", "unit", "groupKind"],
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
    "Computed traits (PRO-11): counters and aggregates over events, returned in the profile's `computed` section.",
  items: {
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
        description: "Event field the aggregate reads; required unless agg is count or last_at.",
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
    },
  },
};
