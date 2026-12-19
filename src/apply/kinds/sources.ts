import { type Adapter, rest } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 20;

// A source stores its name, kind, property and tags, and for a public source its allowed origins
// and app ids; other YAML fields never count as drift. The name and the kind cannot change.
const base = rest("sources", {
  compare: ["propertyId", "tags", "kind", "allowedOrigins", "appIds"],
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
    },
  },
};
