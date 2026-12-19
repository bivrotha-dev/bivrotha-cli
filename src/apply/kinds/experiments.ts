import { type Adapter, byName, enc, pid, rowsOf, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 80;

// FLG-2: experiments as their own object (hypothesis, metrics, schedule).
export const kind = {
  key: byName,
  property: true,
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "experiments")).map((r) => ({
      ...r,
      name: String(r.name),
    }));
  },
  create: async (ctx, d) =>
    void (await ctx.call("POST", "experiments", {
      ...without(d, "property"),
      propertyId: pid(ctx, d),
    })),
  // Design fields only, and only while the experiment is a draft (the API answers 409 otherwise).
  update: async (ctx, d, l) =>
    void (await ctx.call(
      "PATCH",
      `experiments/${enc(String(l.id))}`,
      without(d, "property", "propertyId", "flagKey"),
    )),
  remove: async (ctx, l) => void (await ctx.call("DELETE", `experiments/${enc(String(l.id))}`)),
} satisfies Adapter;

/** JSON Schema of the `experiments` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Experiments on a flag (FLG-2): POST /experiments, PATCH /experiments/{id} while draft.",
  items: {
    type: "object",
    required: ["name", "flagKey", "primaryMetric"],
    anyOf: [
      {
        required: ["property"],
      },
      {
        required: ["propertyId"],
      },
    ],
    additionalProperties: false,
    properties: {
      name: {
        $ref: "#/$defs/name",
      },
      property: {
        $ref: "#/$defs/propertyRef",
      },
      propertyId: {
        type: "string",
        format: "uuid",
      },
      flagKey: {
        type: "string",
        pattern: "^[a-z][a-z0-9_.-]{0,63}$",
      },
      hypothesis: {
        type: "string",
        maxLength: 2000,
      },
      primaryMetric: {
        type: "string",
        minLength: 1,
        description: "Event name; conversion = did it after first exposure.",
      },
      guardrails: {
        type: "array",
        maxItems: 10,
        items: {
          type: "object",
          required: ["event", "max_drop_pct"],
          additionalProperties: false,
          properties: {
            event: {
              type: "string",
              minLength: 1,
            },
            max_drop_pct: {
              type: "number",
              exclusiveMinimum: 0,
              maximum: 100,
            },
          },
        },
      },
      controlVariant: {
        type: "string",
        minLength: 1,
      },
      baselineRate: {
        type: "number",
        exclusiveMinimum: 0,
        exclusiveMaximum: 1,
      },
      minDetectableEffect: {
        type: "number",
        exclusiveMinimum: 0,
      },
      alpha: {
        type: "number",
        exclusiveMinimum: 0,
        exclusiveMaximum: 0.5,
      },
      power: {
        type: "number",
        minimum: 0.5,
        exclusiveMaximum: 1,
      },
      autoRollback: {
        type: "boolean",
      },
    },
  },
};
