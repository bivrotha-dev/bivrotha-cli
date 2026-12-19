import { type Adapter, saveRules } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 150;

export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  async list(ctx) {
    const j = (await ctx.call("GET", "identity/rules")) as { rules?: Record<string, unknown> };
    return j?.rules ? [{ ...j.rules, name: "default" }] : [];
  },
  create: (ctx, d) => saveRules(ctx, d),
  update: (ctx, d) => saveRules(ctx, d),
} satisfies Adapter;

/** JSON Schema of the `identityRules` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "Identity resolution rules (one per org). A change saves a new version for future observations.",
  required: ["priority"],
  properties: {
    priority: {
      type: "array",
      items: {
        enum: ["network_handoff", "contact_token", "account_id", "property_id"],
      },
      uniqueItems: true,
    },
    limits: {
      type: "object",
      propertyNames: {
        enum: ["network_handoff", "contact_token", "account_id", "property_id"],
      },
      additionalProperties: {
        type: "integer",
        minimum: 1,
      },
    },
    sharedDeviceWeight: {
      type: "number",
      minimum: 0,
      maximum: 1,
      description:
        "PF-22: how much an anonymous event from a device that carried more than one account counts (0 to 1, default 0.5; 1 turns the discount off). Left out, the active value stays.",
    },
  },
};
