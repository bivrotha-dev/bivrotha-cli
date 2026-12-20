import { type Adapter, byName, enc, rowsOf, savePrediction } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 100;

export const kind = {
  key: byName,
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "predictions")).map((r) => {
      // the stored spec spells the kind group_kind; the config (and the API's input) say groupKind
      const { group_kind: groupKind, ...spec } = (r.spec as Record<string, unknown>) ?? {};
      return { ...spec, ...(groupKind ? { groupKind } : {}), name: String(r.name) };
    });
  },
  create: (ctx, d) => savePrediction(ctx, d),
  update: (ctx, d) => savePrediction(ctx, d),
  remove: async (ctx, l) => void (await ctx.call("DELETE", `predictions?name=${enc(l.name)}`)),
} satisfies Adapter;

/** JSON Schema of the `predictions` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  items: {
    type: "object",
    required: [
      "name",
      "features",
      "purpose",
      "l2",
      "learning_rate",
      "epochs",
      "holdout_pct",
      "min_examples",
    ],
    properties: {
      name: {
        type: "string",
        maxLength: 64,
      },
      features: {
        type: "array",
        items: {
          type: "string",
        },
        maxItems: 100,
      },
      purpose: {
        $ref: "#/$defs/purpose",
      },
      l2: {
        type: "number",
        minimum: 0,
        maximum: 100,
      },
      learning_rate: {
        type: "number",
        exclusiveMinimum: 0,
        maximum: 10,
      },
      epochs: {
        type: "integer",
        minimum: 1,
        maximum: 5000,
      },
      holdout_pct: {
        type: "integer",
        minimum: 1,
        maximum: 50,
      },
      min_examples: {
        type: "integer",
        minimum: 1,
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
      label: {
        type: "object",
        description:
          "What the model predicts: positive when the person does any of `any_of` within horizon_days, or none of them with `absent`. Each clause is an event name (`*` is any event) and `where` conditions on its attributes, like an audience event rule (up to 10 clauses and 10 conditions each). Replaces label_event, label_absent and label_where.",
        required: ["any_of"],
        properties: {
          any_of: {
            type: "array",
            minItems: 1,
            maxItems: 10,
            items: {
              type: "object",
              required: ["event"],
              properties: {
                event: { type: "string", minLength: 1, maxLength: 128 },
                where: {
                  type: "array",
                  maxItems: 10,
                  items: {
                    type: "object",
                    required: ["path", "op"],
                    properties: {
                      path: { type: "string" },
                      op: { type: "string" },
                      value: {},
                    },
                  },
                },
              },
            },
          },
          absent: { type: "boolean" },
        },
      },
      population: {
        type: "object",
        description:
          "The audience the model trains and scores on: {audience_id}, or {definition} (saved as the audience prediction.<name>.population). Training uses who was in it at the cut-off, scoring who is in it now. Omit for everyone with events.",
        properties: {
          audience_id: { type: "string", format: "uuid" },
          definition: { type: "object" },
        },
      },
    },
  },
};
