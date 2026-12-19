import type { Adapter, Ctx, Item } from "./_lib.ts";

/** Position in the apply order (after the preference centre). A new kind picks a free number. */
export const order = 290;

const FIELDS = ["include", "traits", "top"];
const DEFAULTS: Record<string, unknown> = { include: [], traits: [], top: 5 };

// PF-16: which sections, trait keys and rows GET /profiles/panel answers when a call names none.
export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  compare: FIELDS,
  async list(ctx) {
    const j = (await ctx.call("GET", "profiles/panel/layout")) as Item | null;
    return j ? [{ ...j, name: "default" }] : [];
  },
  create: (ctx, d) => save(ctx, d),
  update: (ctx, d) => save(ctx, d),
  view: (d) => ({ ...DEFAULTS, ...d }),
} satisfies Adapter;

const save = async (ctx: Ctx, d: Item) => {
  const body: Record<string, unknown> = { orgId: ctx.org };
  for (const k of FIELDS) body[k] = d[k] ?? DEFAULTS[k];
  await ctx.call("PUT", "profiles/panel/layout", body);
};

/** JSON Schema of the `profilePanel` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "The support panel layout: which extra sections, trait keys and how many rows GET /profiles/panel answers when a call names none of its own (one per org).",
  properties: {
    include: {
      type: "array",
      items: { enum: ["computed", "preferences", "groups"] },
      uniqueItems: true,
      maxItems: 3,
    },
    traits: {
      type: "array",
      items: { type: "string", pattern: "^[A-Za-z][A-Za-z0-9_.]{0,63}$" },
      maxItems: 20,
      uniqueItems: true,
    },
    top: { type: "integer", minimum: 1, maximum: 20 },
  },
  additionalProperties: false,
};
