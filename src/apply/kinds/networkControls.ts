import { type Adapter, byProperty, enc, type Item, pid, propIds, without } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 290;

const path = (id: string) => `properties/${enc(id)}/network`;

// NET-4, MK-14: what one property shares with the network (PUT /properties/{id}/network replaces it).
export const kind = {
  key: byProperty,
  label: (r) => String(r.property ?? r.propertyId),
  property: true,
  async list(ctx, desired) {
    const out: Item[] = [];
    for (const p of propIds(ctx, desired)) {
      const doc = (await ctx.call("GET", path(p))) as Record<string, unknown> | null;
      if (doc && typeof doc === "object" && !Array.isArray(doc))
        out.push({ ...doc, name: p, propertyId: p });
    }
    return out;
  },
  create: async (ctx, d) =>
    void (await ctx.call("PUT", path(pid(ctx, d)), without(d, "name", "property", "propertyId"))),
  update: async (ctx, d) =>
    void (await ctx.call("PUT", path(pid(ctx, d)), without(d, "name", "property", "propertyId"))),
} satisfies Adapter;

const names = (description: string) => ({
  type: "array",
  maxItems: 200,
  items: { type: "string", minLength: 1 },
  description,
});

/** JSON Schema of the `networkControls` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "What one property shares with the network (NET-4): PUT /properties/{id}/network replaces the controls. Empty allow lists mean everything.",
  items: {
    type: "object",
    anyOf: [{ required: ["property"] }, { required: ["propertyId"] }],
    additionalProperties: false,
    properties: {
      property: { $ref: "#/$defs/propertyRef" },
      propertyId: { type: "string", format: "uuid" },
      sharedBranches: names("Taxonomy branches that may cross; empty = every branch."),
      blockedBranches: names("Taxonomy branches that never cross; beats an allowed one."),
      sharedEvents: names("Event names that may cross; empty = every event."),
      blockedEvents: names("Event names that never cross."),
      allowedSites: names("Other members (org ids or domains) this property works with."),
      blockedSites: names("Other members (org ids or domains) it never works with."),
      allowedNiches: names("Other members by category (taxonomy branches)."),
      blockedNiches: names("Other members by category it never works with."),
      requireGroup: {
        type: "boolean",
        default: false,
        description:
          "MK-14: an event that names no group (groupId) is never shared, so a call site that forgot the group fails closed.",
      },
      holdoutPct: {
        type: "integer",
        minimum: 0,
        maximum: 50,
        default: 10,
        description:
          "IN-83: the share of people held out of network interests so network lift can be measured. 0 turns the experiment off, so the lift report is empty by design.",
      },
      holdoutScope: {
        type: "string",
        enum: ["returning", "cold_start", "all"],
        default: "returning",
        description:
          "IN-83: who is held out: people with a history of their own (returning), people with none (cold_start) or everyone (all).",
      },
    },
  },
};
