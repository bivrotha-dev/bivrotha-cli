import { type Adapter, rest } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 20;

// A source stores its name, kind, property and tags, for a public source its allowed origins and
// app ids, and the controls the edge enforces (EV-71); other YAML fields never count as drift.
// The kind cannot change; a rename is a new name for the same id, which a config file cannot
// express (the name is its key), so use `sources update <id> --name` for it.
const base = rest("sources", {
  compare: [
    "propertyId",
    "tags",
    "kind",
    "allowedOrigins",
    "appIds",
    "paused",
    "allowedEvents",
    "schemaMode",
    "ratePerSecond",
    "dailyBudget",
    "allowedIps",
    "testMode",
    "skewCorrection",
  ],
});
export const kind = {
  ...base,
  // the built-in `default` source is each property's own public key: no config file owns it
  list: async (ctx, desired) => (await base.list(ctx, desired)).filter((s) => !s.builtIn),
} satisfies Adapter;

/** JSON Schema of the `sources` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  items: {
    type: "object",
    required: ["name"],
    properties: {
      name: {
        $ref: "#/$defs/name",
      },
      kind: {
        enum: ["server", "public"],
        default: "server",
        description:
          "server: a write key for a backend. public: a public key of its own for one shipped client (needs a property).",
      },
      propertyId: {
        type: ["string", "null"],
      },
      property: {
        $ref: "#/$defs/propertyRef",
      },
      tags: {
        type: "array",
        items: {
          type: "string",
        },
        maxItems: 50,
      },
      allowedOrigins: {
        type: "array",
        items: {
          type: "string",
        },
        maxItems: 50,
        description:
          "Public sources: domains (example.com, *.example.com) or whole origins (chrome-extension://<id>). Empty: the property's domains.",
      },
      appIds: {
        type: "array",
        items: {
          type: "string",
        },
        maxItems: 50,
        description:
          "Public sources: bundle ids, package names or extension ids accepted in X-Bivrotha-App.",
      },
      paused: {
        type: "boolean",
        description: "true: the edge refuses every write of the source (403 source_paused).",
      },
      allowedEvents: {
        type: "array",
        items: {
          type: "string",
        },
        maxItems: 200,
        description:
          "Event names the source may send: exact names or a prefix ending in * (invoice_*). identify, traits and group count as names. Empty: every event.",
      },
      schemaMode: {
        enum: ["off", "warn", "quarantine", "reject", null],
        description:
          "Schema mode of the property's event policy for this source's events. null: the property's.",
      },
      ratePerSecond: {
        type: ["integer", "null"],
        minimum: 1,
        maximum: 100000,
        description:
          "Requests per second the source may send (429 rate_limited, scope source). null: only the property's limits.",
      },
      dailyBudget: {
        type: ["integer", "null"],
        minimum: 1,
        description: "Events per UTC day over all event names. null: no budget.",
      },
      allowedIps: {
        type: "array",
        items: {
          type: "string",
        },
        maxItems: 100,
        description: "Server sources: addresses or CIDRs the key may be used from. Empty: any.",
      },
      testMode: {
        type: "boolean",
        description: "true: the source's events go to the test lane.",
      },
      skewCorrection: {
        type: "boolean",
        default: true,
        description: "false: the edge ignores sentAt for this source.",
      },
    },
  },
};
