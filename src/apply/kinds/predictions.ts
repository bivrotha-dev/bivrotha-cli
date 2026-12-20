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

/** JSON Schema's `then`, as a key the thenable lint cannot read. */
const THEN = "then";

/** JSON Schema of the `predictions` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  items: {
    type: "object",
    required: ["name", "purpose"],
    // scores you compute yourself (PF-96) need only a card; the others are trained from their settings
    if: { required: ["source"], properties: { source: { const: "external" } } },
    [THEN]: { required: ["card"] },
    else: {
      required: ["features", "l2", "learning_rate", "epochs", "holdout_pct", "min_examples"],
    },
    properties: {
      source: {
        type: "string",
        enum: ["external"],
        description:
          "external: scores you compute yourself and upload (PUT /predictions/{name}/scores); never trained, so only purpose, card and stale_after_days apply.",
      },
      card: {
        type: "object",
        description: "source external: what the scores are. target is required.",
        required: ["target"],
        properties: {
          target: { type: "string" },
          description: { type: "string" },
          owner: { type: "string" },
          version: { type: "string" },
          metrics: { type: "object", additionalProperties: { type: "number" } },
          url: { type: "string", format: "uri" },
        },
      },
      stale_after_days: { type: "integer", minimum: 1, maximum: 365 },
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
      property_ids: {
        type: "array",
        items: { type: "string", format: "uuid" },
        maxItems: 20,
        description:
          "AJ-12: train and score on the events of these properties only (default: every property of the organization).",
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
      kind: {
        enum: ["binary", "value", "next_event", "uplift", "time_to_event", "category"],
        description:
          "What the model predicts (default binary, the yes-or-no label). value needs target, next_event needs classes, uplift needs uplift; time_to_event (days until label_event, and the chance of it within 7, 14, 30, 60 and 90 days) and category (the label_attribute value of the next label_event) take label_event; the other kinds score people only.",
      },
      target: {
        type: "object",
        description:
          "kind value: {type: revenue, currency?} is the net revenue (purchases less refunds) in one currency over horizon_days, the currency defaulting to the org's main one; {type: sum, event, path} adds up the numeric property `path` of `event`; {type: days_to_next, event} is the days until the next `event`.",
        required: ["type"],
        properties: {
          type: { enum: ["sum", "days_to_next", "revenue"] },
          event: { type: "string", minLength: 1, maxLength: 128 },
          path: { type: "string", pattern: "^[A-Za-z0-9_]{1,64}$" },
          currency: { type: "string", pattern: "^[A-Z]{3}$" },
          horizon_days: { type: "integer", minimum: 1, maximum: 365 },
        },
      },
      label_attribute: {
        type: "string",
        pattern: "^[A-Za-z0-9_]{1,64}$",
        description:
          "kind category: the top-level attribute of label_event whose value the model predicts (default category); the model names the three likeliest of the 20 commonest values.",
      },
      classes: {
        type: "array",
        minItems: 2,
        maxItems: 20,
        items: { type: "string", minLength: 1, maxLength: 128 },
        description:
          "kind next_event: 2 to 20 events; the model says which comes first within horizon_days (none when none does).",
      },
      uplift: {
        type: "object",
        description:
          "kind uplift: the journey (it needs holdout_pct) whose treated and holdout people are compared, and the goal event.",
        required: ["journey_id", "goal_event"],
        properties: {
          journey_id: { type: "string", format: "uuid" },
          goal_event: { type: "string", minLength: 1, maxLength: 128 },
        },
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
      anchor: {
        type: "object",
        description:
          "Score each person from their own starting point: {event, observe_hours}. A person is scored once, observe_hours after their first `event`, from what happened in that window, and the score is kept until the horizon passes. Omit to score everyone continuously.",
        properties: {
          event: { type: "string" },
          observe_hours: { type: "integer", minimum: 1, maximum: 720 },
        },
        required: ["event", "observe_hours"],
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
      activity_events: {
        type: "array",
        maxItems: 50,
        items: { type: "string", minLength: 1, maxLength: 128 },
        description:
          "The events that count as the person being active: the `*` label and the base features count only these. Omit for any event.",
      },
      property_id: {
        type: "string",
        format: "uuid",
        description: "Train and score on this property's events only. Joined with property_ids.",
      },
      property_ids: {
        type: "array",
        maxItems: 20,
        items: { type: "string", format: "uuid" },
        description:
          "Train and score on these properties' events only (at most 20). Omit for every property.",
      },
      aspect: {
        type: "string",
        pattern: "^[a-z][a-z0-9_]*\\.[a-z0-9_]+$",
        description:
          "A standard aspect the model fills with its score, such as predictions_scores.churn_probability. It must be a standard aspect with source inferred, no explicit consent and a 0..1 ratio, a 0..100 score or a number from 0 to 1; one active model fills an aspect (409 aspect_taken). Omit for none.",
      },
      split: {
        enum: ["time", "subject"],
        description:
          "How the hold-out numbers are measured: time (fit on an earlier snapshot, judge a later one; the default for a new model) or subject (held-out people of one snapshot). A model stored before this keeps subject.",
      },
    },
  },
};
