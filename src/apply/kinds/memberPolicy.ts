import { type Adapter, saveMemberPolicy } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 160;

// K1: the org's member policy (purposes it may process at all; licensing). One per org.
export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  compare: ["allowedPurposes", "licensing"],
  async list(ctx) {
    const j = (await ctx.call("GET", "consent/member-policy")) as Record<string, unknown> | null;
    return j ? [{ ...j, name: "default" }] : [];
  },
  create: (ctx, d) => saveMemberPolicy(ctx, d),
  update: (ctx, d) => saveMemberPolicy(ctx, d),
  view: (d) => ({
    ...d,
    allowedPurposes: [...((d.allowedPurposes as string[] | undefined) ?? [])]
      .map((p) => p.toLowerCase().replace(/^purpose_/, ""))
      .sort(),
    licensing: d.licensing ?? false,
  }),
} satisfies Adapter;

/** JSON Schema of the `memberPolicy` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "The org's member policy (one per org): purposes it may process at all; events whose purposes fall outside it are dropped. Network sharing follows the properties' sharing modes.",
  required: ["allowedPurposes"],
  properties: {
    allowedPurposes: {
      type: "array",
      items: {
        $ref: "#/$defs/purpose",
      },
      uniqueItems: true,
    },
    licensing: {
      type: "boolean",
    },
  },
  additionalProperties: false,
};
