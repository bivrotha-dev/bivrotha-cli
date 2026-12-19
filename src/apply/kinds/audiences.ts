import { type Adapter, rest } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 40;

export const kind = rest("audiences") satisfies Adapter;

/** JSON Schema of the `audiences` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  items: {
    type: "object",
    required: ["name"],
    properties: {
      name: {
        $ref: "#/$defs/name",
      },
      definition: {
        $ref: "#/$defs/json",
      },
      purpose: {
        $ref: "#/$defs/purpose",
      },
      kMin: {
        type: "integer",
        minimum: 1,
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
      activationRole: {
        type: "string",
        pattern: "^[a-z][a-z0-9_]{0,31}$",
        description:
          "Group audiences only: the member role the audience is activated to (default owner).",
      },
    },
  },
};
