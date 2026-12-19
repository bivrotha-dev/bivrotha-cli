import { type Adapter, rest } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 60;

export const kind = rest("transformations") satisfies Adapter;

/** JSON Schema of the `transformations` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  items: {
    type: "object",
    required: ["name", "kind"],
    properties: {
      name: {
        $ref: "#/$defs/name",
      },
      eventName: {
        type: "string",
      },
      kind: {
        enum: ["dsl", "js"],
      },
      spec: {
        $ref: "#/$defs/json",
      },
      source: {
        type: "string",
      },
      active: {
        type: "boolean",
      },
      propertyIds: {
        type: "array",
        items: { type: "string" },
        maxItems: 50,
      },
      sources: {
        type: "array",
        items: { type: "string" },
        maxItems: 50,
      },
      connectors: {
        type: "array",
        items: { type: "string" },
        maxItems: 50,
      },
      order: {
        type: "integer",
        minimum: 0,
        maximum: 10000,
      },
    },
  },
};
