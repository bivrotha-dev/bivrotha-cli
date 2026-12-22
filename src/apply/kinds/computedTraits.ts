import { type Adapter, byName, enc, type Item, rowsOf, traitPut, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 200;

// PRO-11: counters and aggregates over events, returned on the profile.
/** A ratio and a formula take no event, window or unit: the API answers them with the defaults (`unit: person`). */
const SHAPE: Record<string, string[]> = {
  ratio: ["name", "agg", "ratio"],
  expr: ["name", "agg", "expr", "aspect"],
};
const onlyShape = (i: Item): Item => {
  const keep = SHAPE[String(i.agg)];
  return keep
    ? (Object.fromEntries(Object.entries(i).filter(([k]) => keep.includes(k))) as Item)
    : i;
};

export const kind = {
  key: byName,
  compare: [
    "event",
    "events",
    "formula",
    "where",
    "field",
    "agg",
    "windowDays",
    "unit",
    "groupKind",
    "aspects",
    "notify",
    "groupBy",
    "maxKeys",
    "k",
    "ratio",
    "currency",
    "convert",
    "window",
    "expr",
    "net",
    "propertyIds",
    "sourceNames",
    "aspect",
  ],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "computed-traits")).map((r) =>
      onlyShape({
        // the build state (PF-85) is the server's, not part of the definition a file manages
        ...without(
          r as Item,
          "property",
          "status",
          "backfill",
          "coverage",
          "lastComputedAt",
          "updatedAt",
          "aspectErrors",
        ),
        name: String(r.name),
        ...(r.property !== undefined ? { field: r.property } : {}),
      }),
    );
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
        required: ["name", "formula"],
        additionalProperties: false,
        description:
          "A formula (PF-82): + - * / and parentheses over the names of other number traits, such as `sales_30d / listings_30d`. No event, window or other setting; no value while a trait it reads has none.",
        properties: {
          name: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" },
          formula: { type: "string", minLength: 1, maxLength: 256 },
          agg: { const: "formula" },
        },
      },
      {
        type: "object",
        required: ["name", "agg"],
        additionalProperties: false,
        description:
          "Counts one event (`event`) or several (`events`, 1 to 10 names counted together); give one of the two.",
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
          events: {
            type: "array",
            minItems: 1,
            maxItems: 10,
            items: { type: "string", minLength: 1, maxLength: 128 },
            description: "PF-82: count the events of these names together, instead of `event`.",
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
                  enum: [
                    "eq",
                    "ne",
                    "gt",
                    "gte",
                    "lt",
                    "lte",
                    "contains",
                    "exists",
                    "not_exists",
                    "known",
                    "unknown",
                  ],
                },
                value: {},
                if_absent: {
                  type: "boolean",
                  description:
                    "MK-Q10: what an event without this property means: true matches, false does not. Not with exists, not_exists, known, unknown.",
                },
              },
            },
          },
          field: {
            type: "string",
            minLength: 1,
            maxLength: 256,
            description:
              "Event field the aggregate reads; required unless agg is count, last_at, first_at, days_since_last or distinct_days.",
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
              "top_k",
              "first_at",
              "days_since_last",
              "distinct_days",
            ],
          },
          windowDays: {
            type: ["integer", "null"],
            minimum: 0,
            maximum: 366,
            description:
              "Days 1 to 366; null (or 0) is the lifetime: every event since the trait was defined, history included (PF-83; not for unique_count, most_frequent, top_k). Give this or window.",
          },
          window: {
            type: "object",
            description:
              "MK-25: the span counted in place of windowDays: {type: rolling, days}, {type: calendar_month, utc_offset_minutes?} (the month so far) or {type: period, start_trait} (since the date a trait holds, such as a billing period start). Counted in UTC day buckets, so at most 366 days back.",
            required: ["type"],
            properties: {
              type: { enum: ["rolling", "calendar_month", "period"] },
              days: { type: "integer", minimum: 1, maximum: 366 },
              utc_offset_minutes: { type: "integer", minimum: -840, maximum: 840 },
              start_trait: { type: "string", minLength: 1, maxLength: 256 },
            },
          },
          groupBy: {
            type: "string",
            minLength: 1,
            maxLength: 256,
            description:
              "F-P15: count, sum, avg, min or max (MK-92: also most_frequent) per value of this event field; read one key as the trait `<name>.<key>`.",
          },
          maxKeys: {
            type: "integer",
            minimum: 1,
            maximum: 50,
            description: "Keys kept with groupBy (default 20); the rest add up under `_other`.",
          },
          k: {
            type: "integer",
            minimum: 1,
            maximum: 20,
            description: "top_k: values reported (default 5).",
          },
          currency: {
            type: "string",
            pattern: "^[A-Z]{3}$",
            description:
              "MK-Q9: sum, avg, min, max, first, last over an amount: keep only this currency. Without it the value exists only while every event has one currency.",
          },
          convert: {
            type: "boolean",
            description:
              "With currency: convert other currencies at the stored rates (approximate).",
          },
          net: {
            type: "boolean",
            description:
              "PF-84: net of refunds: what refunds took off a purchase is subtracted from its amount (sum, avg, min, max, first, last over a property).",
          },
          propertyIds: {
            type: "array",
            minItems: 1,
            maxItems: 20,
            items: { type: "string", format: "uuid" },
            description: "PF-87: count only the events of these properties (not with propertyId).",
          },
          sourceNames: {
            type: "array",
            minItems: 1,
            maxItems: 20,
            items: { type: "string", minLength: 1, maxLength: 128 },
            description:
              "PF-87: count only the events these sources sent (the credential's source name).",
          },
          aspect: {
            type: "string",
            minLength: 1,
            maxLength: 200,
            description:
              "PF-88: the standard aspect key the result is written to as a derived value; the aspect's type must fit the aggregate (MK-25: a number, ratio or score aspect for agg expr).",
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
      {
        type: "object",
        required: ["name", "agg", "ratio"],
        additionalProperties: false,
        description:
          "A ratio (F-P15): numerator / denominator, two other traits (per key when both are keyed by the same field).",
        properties: {
          name: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" },
          agg: { const: "ratio" },
          ratio: {
            type: "object",
            required: ["numerator", "denominator"],
            additionalProperties: false,
            properties: {
              numerator: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" },
              denominator: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" },
            },
          },
        },
      },
      {
        type: "object",
        required: ["name", "agg", "expr"],
        additionalProperties: false,
        description:
          "A formula (MK-25) over other computed traits and profile traits: `crossposts_this_period / trait:limits.crossposts`, `days_until(trait:billing.period_end)`, min(), max(). No value when an operand is missing or the divisor is 0.",
        properties: {
          name: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" },
          agg: { const: "expr" },
          expr: { type: "string", minLength: 1, maxLength: 512 },
          aspect: { type: "string", minLength: 1, maxLength: 200 },
        },
      },
    ],
  },
};
