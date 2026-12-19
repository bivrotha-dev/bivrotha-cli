import { type Adapter, byName, rowsOf, schemaSettingsPut, schemaSettingsView } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 250;

// EV-4 / EV-5 / CS-59: per event name, allowed schema changes, sensitive fields and the fields that
// describe an item. No delete route.
export const kind = {
  key: byName,
  compare: ["compatibility", "sensitive", "subjectMatter"],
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
    "Per event name (EV-4, EV-5, CS-59): which schema changes are allowed, which attributes are sensitive (attribute -> purposes allowed to keep it) and which fields describe an item, not the person (subjectMatter: a sensitive word in them keeps the event and is not used for inference). `*` is the default row for every event and takes subjectMatter only. PUT /schemas/settings; there is no delete, so --prune leaves them.",
  items: {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        pattern: "^(\\*|[a-z][a-z0-9_.]{0,63})$",
        description: "The event name, or * for the default row of every event.",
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
      subjectMatter: {
        type: "object",
        description:
          "Attribute path -> item. Top-level names or dotted paths; array items are written without an index (items.title).",
        propertyNames: {
          pattern: "^[A-Za-z_][A-Za-z0-9_]{0,63}(\\.[A-Za-z_][A-Za-z0-9_]{0,63}){0,7}$",
        },
        additionalProperties: {
          enum: ["item"],
        },
      },
    },
  },
};
