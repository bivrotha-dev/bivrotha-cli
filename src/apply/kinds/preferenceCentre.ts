import { type Adapter, BRANDING, BRANDING_DEFAULTS, type Item, saveBranding } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 170;

// PREF-4: branding of the hosted preference centre and the origins that may frame it.
export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  compare: [...BRANDING],
  async list(ctx) {
    const j = (await ctx.call("GET", "consent/preference-centre")) as Item | null;
    return j ? [{ ...j, name: "default" }] : [];
  },
  create: (ctx, d) => saveBranding(ctx, d),
  update: (ctx, d) => saveBranding(ctx, d),
  view: (d) => ({ ...BRANDING_DEFAULTS, ...d }),
} satisfies Adapter;

/** JSON Schema of the `preferenceCentre` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "Branding of the hosted preference centre (/preferences?org=<id>) and the https origins allowed to frame it (one per org).",
  properties: {
    title: {
      type: ["string", "null"],
      maxLength: 120,
    },
    logoUrl: {
      type: ["string", "null"],
      pattern: "^https://",
    },
    accent: {
      type: ["string", "null"],
      pattern: "^#[0-9a-fA-F]{6}$",
    },
    background: {
      type: ["string", "null"],
      pattern: "^#[0-9a-fA-F]{6}$",
    },
    text: {
      type: ["string", "null"],
      pattern: "^#[0-9a-fA-F]{6}$",
    },
    theme: {
      enum: ["light", "dark", "auto"],
    },
    frameAncestors: {
      type: "array",
      items: {
        type: "string",
        pattern: "^https://",
      },
      maxItems: 20,
      uniqueItems: true,
    },
  },
  additionalProperties: false,
};
