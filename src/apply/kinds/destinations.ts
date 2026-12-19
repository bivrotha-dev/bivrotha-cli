import { type Adapter, rest, sha } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 30;

export const kind = rest("destinations", {
  view(d) {
    const c = d.config;
    if (!c || typeof c !== "object") return d;
    return { ...d, config: Object.fromEntries(Object.entries(c).map(([k, v]) => [k, sha(v)])) };
  },
}) satisfies Adapter;

/** JSON Schema of the `destinations` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  items: {
    type: "object",
    required: ["name", "catalogId"],
    properties: {
      name: {
        $ref: "#/$defs/name",
      },
      catalogId: {
        type: "string",
      },
      config: {
        type: "object",
        description:
          "Fields named like secrets (apiKey, token, secret, password...) must be a secret reference.",
        additionalProperties: true,
      },
      enabled: {
        type: "boolean",
      },
    },
  },
};
