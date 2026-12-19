import { type Adapter, eventPolicyView, perProperty } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 240;

// EV-5 / EV-13: PII mode, schema mode, sampling and daily budgets per property.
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
          lateEvents: doc.lateEvents ?? {},
          unknownEvents: doc.unknownEvents ?? null,
          unregisteredFields: doc.unregisteredFields ?? null,
          rules: doc.rules ?? {},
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
      lateEvents: {
        type: "object",
        description:
          "What an old event may trigger (EV-25). lateAfterSeconds (60 to 86400, default 3600) and action (mark or profile_only) say when an event is late; journeysMaxAgeSeconds (60 to 34128000) replaces lateAfterSeconds for the property; destinationsMaxAgeSeconds (60 to 34128000) keeps events older than that out of ads, CRM, chat and automation destinations (null: no limit).",
        additionalProperties: false,
        properties: {
          lateAfterSeconds: { type: "integer", minimum: 60, maximum: 86400 },
          action: { enum: ["mark", "profile_only"] },
          journeysMaxAgeSeconds: { type: ["integer", "null"], minimum: 60, maximum: 34128000 },
          destinationsMaxAgeSeconds: { type: ["integer", "null"], minimum: 60, maximum: 34128000 },
        },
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
            dailyBudget: {
              type: "integer",
              minimum: 1,
              maximum: 1000000000,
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
