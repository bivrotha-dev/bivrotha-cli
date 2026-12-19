import type { Adapter } from "./_lib.ts";

/** Position in the apply order (after the per-property consent kinds). A new kind picks a free number. */
export const order = 223;

const put = (ctx: Parameters<Adapter["create"]>[0], d: Record<string, unknown>) =>
  ctx.call("PUT", "consent/settings", { defaultScope: d.defaultScope });

// CS-13: where an answer holds when a consent write names no scope. One per org.
export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  compare: ["defaultScope"],
  pending: "consent default scope (CS-13)",
  async list(ctx) {
    const j = (await ctx.call("GET", "consent/settings")) as Record<string, unknown> | null;
    return j && typeof j.defaultScope === "string"
      ? [{ name: "default", defaultScope: j.defaultScope }]
      : [];
  },
  create: (ctx, d) => put(ctx, d).then(() => undefined),
  update: (ctx, d) => put(ctx, d).then(() => undefined),
  view: (d) => ({ ...d, defaultScope: d.defaultScope ?? "org" }),
} satisfies Adapter;

/** JSON Schema of the `consentScope` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "Where an answer holds when a consent write names no scope (CS-13): `property` (the property it was written on) or `org` (every property of the org). One per org; PUT /consent/settings. New orgs start on property. Sensitive (CFG-8).",
  required: ["defaultScope"],
  additionalProperties: false,
  properties: {
    defaultScope: { enum: ["property", "org"] },
  },
};
