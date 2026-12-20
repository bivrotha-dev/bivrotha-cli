import type { Adapter, Ctx, Item } from "./_lib.ts";

/** Position in the apply order. A new kind picks a free number. */
export const order = 161;

const MODES = ["auto", "notify_then_auto", "controller_approves"];

const save = async (ctx: Ctx, d: Item) => {
  await ctx.call("PUT", "consent/rights-policy", {
    orgId: ctx.org,
    mode: d.mode,
    ...(d.autoAfterDays === undefined ? {} : { autoAfterDays: d.autoAfterDays }),
    ...(d.dueSoonDays === undefined ? {} : { dueSoonDays: d.dueSoonDays }),
    ...(d.contactUrl ? { contactUrl: d.contactUrl } : {}),
  });
};

// CS-44: how requests that reach the platform directly are handled for the org. One per org.
export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  compare: ["mode", "autoAfterDays", "dueSoonDays", "contactUrl"],
  async list(ctx) {
    const j = (await ctx.call("GET", "consent/rights-policy")) as Record<string, unknown> | null;
    return j ? [{ ...j, name: "default" }] : [];
  },
  create: (ctx, d) => save(ctx, d),
  update: (ctx, d) => save(ctx, d),
  view: (d) => ({
    ...d,
    autoAfterDays: d.autoAfterDays ?? 7,
    dueSoonDays: d.dueSoonDays ?? 7,
    contactUrl: d.contactUrl ?? null,
  }),
} satisfies Adapter;

/** JSON Schema of the `rightsPolicy` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "How requests that reach the platform directly (the public rights page, the regulator list) are handled for the org (one per org). An org whose properties are all private can only use controller_approves.",
  required: ["mode"],
  properties: {
    mode: { enum: MODES },
    autoAfterDays: { type: "integer", minimum: 1, maximum: 30 },
    dueSoonDays: { type: "integer", minimum: 1, maximum: 30 },
    contactUrl: { type: "string", pattern: "^https://" },
  },
  additionalProperties: false,
};
