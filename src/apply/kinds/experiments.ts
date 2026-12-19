import { type Adapter, byName, enc, type Item, pid, rowsOf, without } from "./_lib.ts";
import {
  canonExperiment,
  guardrailProperties,
  guardrailsError,
  metricError,
  metricSchema,
} from "./_metric.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 80;

// FLG-2: experiments as their own object (hypothesis, metrics, schedule).
export const kind = {
  key: byName,
  property: true,
  // AJ-78/AJ-81: the metric objects and guardrails fail here with the API's wording, before the plan.
  check(r) {
    const pm = r.primaryMetric;
    if (pm && typeof pm === "object") {
      const err = metricError(pm as Record<string, unknown>, "experiments: primaryMetric");
      if (err) throw new Error(err);
    }
    const more = r.secondaryMetrics;
    if (more !== undefined) {
      if (!Array.isArray(more) || more.length > 10)
        throw new Error("experiments: secondaryMetrics: a list of at most 10");
      for (const m of more as Record<string, unknown>[]) {
        const err = metricError(m, `experiments: secondary metric ${String(m?.event)}`);
        if (err) throw new Error(err);
      }
    }
    if (r.guardrails !== undefined) {
      const err = guardrailsError(r.guardrails, "experiments: guardrails");
      if (err) throw new Error(err);
    }
  },
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "experiments")).map((r) => ({
      ...canonExperiment(r),
      name: String(r.name),
    }));
  },
  // What the file says and what the API returns are compared in one canonical form (a plain
  // conversion is its event name, a guardrail uses snake_case limits).
  view: (d) => canonExperiment(d) as Item,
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
        anyOf: [{ type: "string", minLength: 1 }, metricSchema],
        description:
          "An event name (conversion = did it after first exposure) or a metric object {event, kind, where, valueAttr, windowSecs, retention, after} (AJ-78).",
      },
      secondaryMetrics: {
        type: "array",
        maxItems: 10,
        items: metricSchema,
        description: "AJ-78: more metrics reported with the primary; not corrected for multiple comparisons.",
      },
      guardrails: {
        type: "array",
        maxItems: 10,
        items: {
          type: "object",
          additionalProperties: false,
          anyOf: [{ required: ["event"] }, { required: ["metric"] }],
          properties: {
            ...guardrailProperties,
            maxChangePct: { type: "number", exclusiveMinimum: 0, maximum: 10000 },
            maxDropPct: { type: "number", exclusiveMinimum: 0, maximum: 100 },
            minExposed: { type: "integer", minimum: 50, maximum: 1000000 },
          },
          description:
            "AJ-81: a metric that must not fall (direction drop, maxDropPct) or grow (direction rise, maxChangePct) by more than the limit.",
        },
      },
      baselineMean: {
        type: ["number", "null"],
        exclusiveMinimum: 0,
        description: "AJ-78: count and sum primary metric: the control's per-person mean, for the sample size.",
      },
      baselineSd: {
        type: ["number", "null"],
        exclusiveMinimum: 0,
        description: "AJ-78: count and sum primary metric: the control's per-person standard deviation.",
      },
      analysis: {
        enum: ["sequential", "fixed"],
        default: "sequential",
        description:
          "AJ-79: sequential = always-valid p-value, peeking is safe; fixed = p-value and interval withheld until the planned sample.",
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
