import { type Adapter, byName, enc, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 215;

const FIELDS = ["kind", "metric", "cohortBy", "minGroups", "epsilon", "higherIsBetter"];

// MK-15: benchmarks between the groups of one kind (the engine ranks them once a day).
export const kind = {
  key: byName,
  compare: FIELDS,
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "profiles/groups/benchmarks")).map((r) => ({
      ...Object.fromEntries(FIELDS.map((k) => [k, r[k]])),
      name: String(r.name),
    }));
  },
  create: async (ctx, d) => void (await ctx.call("PUT", "profiles/groups/benchmarks", d)),
  update: async (ctx, d) => void (await ctx.call("PUT", "profiles/groups/benchmarks", d)),
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `profiles/groups/benchmarks?name=${enc(l.name)}`)),
} satisfies Adapter;

/** JSON Schema of the `groupBenchmarks` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Benchmarks between the groups of one kind (MK-15): quartiles per cohort and each group's percentile, computed daily.",
  items: {
    type: "object",
    required: ["name", "kind", "metric"],
    additionalProperties: false,
    properties: {
      name: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" },
      kind: { type: "string", pattern: "^[a-z][a-z0-9_]{0,31}$" },
      metric: {
        type: "string",
        description: "A group computed trait, or trait.<key> for a numeric group trait.",
        minLength: 1,
        maxLength: 128,
      },
      cohortBy: {
        type: "array",
        maxItems: 3,
        items: { type: "string", minLength: 1, maxLength: 128 },
      },
      minGroups: { type: "integer", minimum: 5, maximum: 10000 },
      epsilon: { type: ["number", "null"], exclusiveMinimum: 0 },
      higherIsBetter: { type: "boolean" },
    },
  },
} as const;
