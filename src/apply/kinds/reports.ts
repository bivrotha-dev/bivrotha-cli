import { type Adapter, byName, enc, rowsOf, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 146;

// AN-6: saved reports, identified by their name.
export const kind = {
  key: byName,
  metaKind: "reports",
  // the report has its own description
  metaFields: ["labels"],
  compare: ["description", "definition", "schedule"],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "analytics/reports")).map((r) => ({
      ...r,
      name: String(r.name),
    }));
  },
  create: async (ctx, d) =>
    void (await ctx.call("POST", "analytics/reports", {
      ...without(d, "property"),
      orgId: ctx.org,
    })),
  update: async (ctx, d, l) =>
    void (await ctx.call("PATCH", `analytics/reports/${enc(String(l.id))}`, {
      ...without(d, "property"),
      orgId: ctx.org,
    })),
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `analytics/reports/${enc(String(l.id))}`)),
} satisfies Adapter;

/** JSON Schema of the `reports` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Saved analytics reports (AN-6), identified by name. `definition` is the report as POST /analytics/reports takes it; `schedule` sends it by email on a rhythm (null: never).",
  items: {
    type: "object",
    required: ["name", "definition"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 120 },
      description: { type: "string", maxLength: 2000 },
      definition: { $ref: "#/$defs/json" },
      schedule: {
        type: ["object", "null"],
        description: "When and to whom the report is sent; null stops deliveries.",
      },
    },
  },
};
