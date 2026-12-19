import { type Adapter, eventPolicyView, perProperty } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 240;

// EV-5 / EV-13 / EV-67 / EV-68: PII mode, schema mode, sampling (by event, subject or session), the never-sample list and daily budgets (drop, hold or sample past them) per property.
export const kind = perProperty("events/policy", "event policy API (EV-5, EV-13)", {
  // A property that never saved a policy answers the defaults with isDefault: nothing live.
  read: (doc) =>
    doc.isDefault
      ? null
      : {
          schemaMode: doc.schemaMode,
          piiMode: doc.piiMode,
          vocabulary: doc.vocabulary,
          sessionTimeoutSeconds: doc.sessionTimeoutSeconds,
          unknownEvents: doc.unknownEvents ?? null,
          unregisteredFields: doc.unregisteredFields ?? null,
          rules: doc.rules ?? {},
          neverSample: doc.neverSample ?? null,
        },
  body: (d) => eventPolicyView(d),
  view: (d) => ({ ...d, ...eventPolicyView(d) }),
}) satisfies Adapter;

/** JSON Schema of the `eventPolicy` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "The event policy of one property (EV-5, EV-13): PUT /events/policy?propertyId= replaces it. Omitted fields take the API defaults (warn, flag, v1, 1800 s session timeout, no rules).",
  items: {
    type: "object",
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
      property: {
        $ref: "#/$defs/propertyRef",
      },
      propertyId: {
        type: "string",
        format: "uuid",
      },
      schemaMode: {
        enum: ["off", "warn", "quarantine", "reject"],
      },
      piiMode: {
        enum: ["off", "flag", "redact", "block"],
      },
      vocabulary: {
        const: "v1",
      },
      sessionTimeoutSeconds: {
        type: "integer",
        description: "Inactivity in seconds that ends a session (EV-22). Default 1800.",
        minimum: 60,
        maximum: 86400,
      },
      unknownEvents: {
        enum: ["allow", "warn", "quarantine", "reject", null],
        description:
          "What to do with an event whose name no schema covers (EV-58); null follows schemaMode.",
      },
      unregisteredFields: {
        enum: ["allow", "warn", "quarantine", "reject", null],
        description:
          "What to do with fields an event's schema does not list (EV-58); null follows schemaMode.",
      },
      neverSample: {
        type: ["array", "null"],
        description:
          "Events no sampling rule applies to (EV-67), up to 200 names. null: identify, traits, group and every event with a money revenue field. [] exempts nothing. A rule that gives a listed event a sampleRate is refused (never_sample_conflict).",
        maxItems: 200,
        items: { type: "string" },
      },
      rules: {
        type: "object",
        description:
          "Event name (or *) -> sampling, daily budget and the event's own schema and PII mode.",
        maxProperties: 500,
        propertyNames: {
          pattern: "^(\\*|[a-z][a-z0-9_.]{0,63})$",
        },
        additionalProperties: {
          type: "object",
          additionalProperties: false,
          properties: {
            sampleRate: {
              type: "number",
              minimum: 0,
              maximum: 1,
            },
            sampleBy: {
              enum: ["event", "subject", "session"],
              description:
                "What the sample rate hashes (EV-67): the event id (default), the person (subject) or the session. subject keeps a person's events together, so funnels stay whole.",
            },
            dailyBudget: {
              type: "integer",
              minimum: 1,
              maximum: 1000000000,
            },
            onOverBudget: {
              enum: ["drop", "quarantine", "sample"],
              description:
                "What happens to an event past dailyBudget (EV-68): dropped (default), held in quarantine (up to 5 times the budget, released with POST /events/quarantine/release) or sampled at overBudgetSampleRate. Needs dailyBudget.",
            },
            overBudgetSampleRate: {
              type: "number",
              minimum: 0,
              maximum: 1,
              description: "The share kept with onOverBudget sample (default 0.1).",
            },
            schemaMode: {
              enum: ["off", "warn", "quarantine", "reject"],
            },
            piiMode: {
              enum: ["off", "flag", "redact", "block"],
            },
          },
        },
      },
    },
  },
};
