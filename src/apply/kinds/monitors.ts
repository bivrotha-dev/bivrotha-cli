import { type Adapter, byName, enc, rowsOf, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 145;

const METRICS = [
  "event_volume",
  "rec_fallback_share",
  "rec_ctr_drop",
  "catalog_stale",
  "rec_fold_late",
  "report_value",
  "audience_size",
];

// AN-7, RC-89, AJ-106: monitors keyed by name. event_volume watches an event; the other metrics watch
// recommendation quality and take `params`. The API gives an event monitor an `event`, and a
// metric monitor none.
export const kind = {
  key: byName,
  compare: [
    "metric",
    "event",
    "target",
    "propertyId",
    "rule",
    "factor",
    "windowHours",
    "windowMinutes",
    "silentMinutes",
    "activeHours",
    "minBaseline",
    "dropFactor",
    "baseline",
    "filters",
    "notifyRecovery",
    "source",
    "params",
    "channels",
    "paused",
  ],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "analytics/monitors")).map((r) => ({
      ...r,
      name: String(r.name),
    }));
  },
  create: async (ctx, d) =>
    void (await ctx.call("POST", "analytics/monitors", {
      ...without(d, "property"),
      orgId: ctx.org,
    })),
  update: async (ctx, d, l) =>
    void (await ctx.call("PATCH", `analytics/monitors/${enc(String(l.id))}`, {
      ...without(d, "property"),
      orgId: ctx.org,
    })),
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `analytics/monitors/${enc(String(l.id))}`)),
} satisfies Adapter;

/** JSON Schema of the `monitors` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Monitors (AN-7, RC-89), keyed by name. metric event_volume (the default) alerts when an event drops to zero or spikes; rec_fallback_share, rec_ctr_drop, catalog_stale and rec_fold_late watch recommendation quality and take params; report_value watches a saved report's value and audience_size an audience's member count (give source). Alerts go to the channels once, when the monitor changes into an alerting state.",
  items: {
    type: "object",
    required: ["name", "channels"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 120 },
      metric: { type: "string", enum: METRICS },
      event: {
        type: "string",
        description: "event_volume only: the event name watched.",
        minLength: 1,
        maxLength: 120,
      },
      property: {
        $ref: "#/$defs/propertyRef",
        description: "Only events of this property, by name, domain or uuid (sent as propertyId).",
      },
      propertyId: { type: ["string", "null"], format: "uuid" },
      target: {
        type: "object",
        description:
          "What the monitor watches: {type: event, event}, {type: source, sourceId} or {type: key, keyId}. Required for event_volume (or send event); a recommendation metric takes only a source or key, with silentMinutes.",
      },
      rule: {
        type: "string",
        enum: ["drop_to_zero", "drop", "spike", "both", "any", "silent"],
        description:
          "drop fires when the value is dropFactor or more below the baseline; any is drop_to_zero, drop or spike.",
      },
      factor: { type: "number", minimum: 1.1, maximum: 100 },
      dropFactor: {
        type: ["number", "null"],
        exclusiveMinimum: 0,
        exclusiveMaximum: 1,
        description:
          "Rules drop and any: 0.4 fires at 40% or more below the baseline (default 0.4).",
      },
      baseline: {
        type: "string",
        enum: ["mean_7d", "same_hour_weekday"],
        description:
          "mean_7d: the mean of the same-sized windows of the previous 7 days. same_hour_weekday: the same window on the same weekday over the previous 4 weeks.",
      },
      filters: {
        type: "array",
        maxItems: 10,
        items: { type: "object" },
        description: "Analytics query filters on the monitored event (event targets only).",
      },
      notifyRecovery: {
        type: "boolean",
        description: "Send a message when the monitor returns to ok (default true).",
      },
      source: {
        type: "object",
        description:
          "{kind: event} (default), {kind: report, reportId, value: total|conversion|uniques|revenue|size} or {kind: audience, audienceId}.",
      },
      windowHours: { type: "integer", minimum: 1, maximum: 168 },
      windowMinutes: {
        type: "integer",
        minimum: 5,
        maximum: 10080,
        multipleOf: 5,
        description: "At most 1440 for an event; up to 10080 for a report or an audience.",
      },
      silentMinutes: {
        type: ["integer", "null"],
        minimum: 5,
        maximum: 1440,
        description:
          "Alert when the target has had no event for this long (rule silent, or beside a recommendation metric).",
      },
      activeHours: {
        type: ["object", "null"],
        description:
          "UTC hours {fromHour, toHour} inside which the monitor is checked, for any metric.",
        required: ["fromHour", "toHour"],
        properties: {
          fromHour: { type: "integer", minimum: 0, maximum: 23 },
          toHour: { type: "integer", minimum: 0, maximum: 23 },
        },
      },
      minBaseline: { type: "number", minimum: 0 },
      params: {
        type: "object",
        description:
          "The metric's settings. rec_fallback_share: slot, threshold (0..1), windowHours (1..24), minAnswers (default 100), fallback. rec_ctr_drop: slot, strategy, dropPct (1..100), minShown (default 1000). catalog_stale: catalog, minutes (5..10080). rec_fold_late: minutes (10..1440).",
      },
      channels: {
        type: "array",
        minItems: 1,
        maxItems: 10,
        items: {
          type: "object",
          required: ["kind"],
          properties: {
            kind: { type: "string", enum: ["email", "webhook"] },
            to: { type: "string", format: "email" },
            url: { type: "string", pattern: "^https://" },
          },
        },
      },
      paused: { type: "boolean" },
    },
  },
};
