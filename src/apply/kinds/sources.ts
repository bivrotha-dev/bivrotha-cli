import { type Adapter, rest } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 20;

// A source stores only its name (write key), property and tags; other YAML fields never count as drift.
export const kind = rest("sources", { compare: ["propertyId", "tags"] }) satisfies Adapter;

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
    },
  },
};
