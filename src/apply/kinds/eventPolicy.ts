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
      rules: {
        type: "object",
        description: "Event name (or *) -> sampling and daily budget.",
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
          },
        },
      },
    },
  },
};
