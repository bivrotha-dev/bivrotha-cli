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
        enum: [
          "network_handoff",
          "contact_token",
          "tenant_contact",
          "account_id",
          "external_id",
          "property_id",
        ],
      },
      uniqueItems: true,
    },
    limits: {
      type: "object",
      description:
        "Per-method link limits (keys per profile), and account_id_per_property_id: how many " +
        "different accounts one anonymous id may be seen with (1 to 20) before it is a shared " +
        "device; set it to the SDK's maxAccountsPerDevice.",
      propertyNames: {
        enum: [
          "network_handoff",
          "contact_token",
          "tenant_contact",
          "account_id",
          "external_id",
          "property_id",
          "account_id_per_property_id",
        ],
      },
      properties: {
        account_id_per_property_id: { type: "integer", minimum: 1, maximum: 20 },
      },
      additionalProperties: {
        type: "integer",
        minimum: 1,
      },
    },
  },
};
