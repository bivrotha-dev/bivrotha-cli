import { type Adapter, byName, enc, type Item, pid, rowsOf, without } from "./_lib.ts";
import {
  canonExperiment,
  experimentMetricSchema,
  guardrailProperties,
  guardrailsError,
  metricError,
} from "./_metric.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 80;

// FLG-2: experiments as their own object (hypothesis, metrics, schedule).
export const kind = {
  key: byName,
  property: true,
  // AJ-78/AJ-81: the metric objects and guardrails fail here with the API's wording, before the plan.
  check(r) {
    // An item experiment's metrics (MK-37: a name, or {event, per}) are checked by the API.
    const subject = r.unit !== "item";
    const own = (m: unknown): m is Record<string, unknown> =>
      subject && !!m && typeof m === "object";
    const pm = r.primaryMetric;
    if (own(pm)) {
      const err = metricError(pm, "experiments: primaryMetric");
      if (err) throw new Error(err);
    }
    const more = r.secondaryMetrics ?? r.metrics;
    if (more !== undefined && subject) {
      if (!Array.isArray(more) || more.length > 10)
        throw new Error("experiments: metrics: a list of at most 10");
      for (const m of more) {
        if (!own(m)) continue;
        const err = metricError(m, `experiments: metric ${String(m.event)}`);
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
    "Experiments on a flag (FLG-2): POST /experiments, PATCH /experiments/{id} while draft (endAt and stopAtSampleSize also while running).",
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
        description:
          "Event name (conversion = did it after first exposure), a metric object {event, kind, where, valueAttr, windowSecs, retention, after} (AJ-78); for unit item also a ready-made metric name (favorite_rate, view_to_offer_rate, views_per_day, offers_per_day, sale) or {event, per}.",
        anyOf: [{ type: "string", minLength: 1 }, experimentMetricSchema],
      },
      unit: {
        type: "string",
        enum: ["subject", "item"],
        description: "What is counted: a person (default) or a catalog item (MK-37).",
      },
      design: {
        type: "string",
        enum: ["split", "sequential"],
        description:
          "Unit item: every item gets one variant (split), or the variants run one after the other (sequential, needs schedule).",
      },
      itemKey: {
        type: "string",
        pattern: "^[A-Za-z_][A-Za-z0-9_]{0,63}$",
        description: "Event attribute that carries the item id. Default item_id.",
      },
      exposureEvent: {
        type: "string",
        minLength: 1,
        description: "Event that is one exposure of an item. Default item_viewed.",
      },
      metrics: {
        type: "array",
        maxItems: 10,
        items: { anyOf: [{ type: "string", minLength: 1 }, experimentMetricSchema] },
        description:
          "Further metrics, not corrected for multiple comparisons: a subject experiment's secondary metrics (AJ-78, up to 10), an item experiment's (MK-37, up to 8: a ready-made name, or {name, event, per}).",
      },
      secondaryMetrics: {
        type: "array",
        maxItems: 10,
        items: { anyOf: [{ type: "string", minLength: 1 }, experimentMetricSchema] },
        description: "Deprecated alias of metrics for a subject experiment (AJ-78).",
      },
      itemScope: {
        type: "object",
        additionalProperties: false,
        description:
          "Unit item: ids (up to 10,000) or at least one of catalog, owner, category, brand. comparison (sequential) names the items that show the time trend.",
        properties: {
          ids: { type: "array", maxItems: 10000, items: { type: "string", minLength: 1 } },
          catalog: { type: "string" },
          owner: { type: "string" },
          category: { type: "string" },
          brand: { type: "string" },
          comparison: {
            type: "object",
            additionalProperties: false,
            properties: {
              catalog: { type: "string" },
              owner: { type: "string" },
              category: { type: "string" },
              brand: { type: "string" },
            },
          },
        },
      },
      schedule: {
        type: "array",
        maxItems: 20,
        description: "Sequential design: one non-overlapping period per variant of the flag.",
        items: {
          type: "object",
          required: ["variant", "startAt", "endAt"],
          additionalProperties: false,
          properties: {
            variant: { type: "string", minLength: 1 },
            startAt: { type: "string", format: "date-time" },
            endAt: { type: "string", format: "date-time" },
          },
        },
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
        description:
          "AJ-78: count and sum primary metric: the control's per-person mean, for the sample size.",
      },
      baselineSd: {
        type: ["number", "null"],
        exclusiveMinimum: 0,
        description:
          "AJ-78: count and sum primary metric: the control's per-person standard deviation.",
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
      varianceReduction: {
        type: "boolean",
        default: true,
        description:
          "AJ-84: adjust each conversion, count and sum metric by what each person did before their first exposure (CUPED), when there is enough history. Draft only.",
      },
      endAt: {
        type: ["string", "null"],
        format: "date-time",
        description:
          "AJ-83: the planned end; the 5-minute job stops the experiment and switches its flag off at this time. Must be after the start. Editable while running.",
      },
      stopAtSampleSize: {
        type: "boolean",
        default: false,
        description:
          "AJ-83: stop (and switch the flag off) as soon as every arm has the planned sample. Editable while running.",
      },
    },
  },
};
