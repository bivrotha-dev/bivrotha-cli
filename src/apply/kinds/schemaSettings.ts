import { type Adapter, byName, rowsOf, schemaSettingsPut, schemaSettingsView } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 250;

// EV-4 / EV-5: per event name, allowed schema changes and sensitive fields. No delete route.
export const kind = {
  key: byName,
  compare: ["compatibility", "sensitive"],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "schemas/settings")).map((r) => ({
      ...r,
      name: String(r.eventName),
    }));
  },
  view: (d) => ({ ...d, ...schemaSettingsView(d) }),
  create: (ctx, d) => schemaSettingsPut(ctx, d),
  update: (ctx, d) => schemaSettingsPut(ctx, d),
} satisfies Adapter;

/** JSON Schema of the `schemaSettings` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Per event name (EV-4, EV-5): which schema changes are allowed and which attributes are sensitive (attribute -> purposes allowed to keep it). PUT /schemas/settings; there is no delete, so --prune leaves them.",
  items: {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        pattern: "^[a-z][a-z0-9_.]{0,63}$",
        description: "The event name.",
      },
      compatibility: {
        enum: ["none", "minor", "major"],
      },
      sensitive: {
        type: "object",
        propertyNames: {
          pattern: "^[A-Za-z_][A-Za-z0-9_]{0,63}$",
        },
        additionalProperties: {
          type: "array",
          maxItems: 10,
          items: {
            type: "string",
          },
        },
      },
    },
  },
};
