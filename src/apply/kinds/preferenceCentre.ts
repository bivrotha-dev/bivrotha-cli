import { type Adapter, BRANDING, BRANDING_DEFAULTS, type Ctx, type Item } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 170;

// CS-50: what the page does with consent and language. A key left out of the file is left as it is
// on the server (the API keeps it), so a file written before these existed changes none of them.
// PF-Q11: scoringToggle (the "do not score me" switch) is kept the same way.
const CONSENT = [
  "consentMode",
  "consentHandoffUrl",
  "defaultLocale",
  "strings",
  "purposeLabels",
  "scoringToggle",
];

async function save(ctx: Ctx, d: Item) {
  const body: Record<string, unknown> = { orgId: ctx.org };
  for (const k of BRANDING) body[k] = d[k] ?? BRANDING_DEFAULTS[k];
  for (const k of CONSENT) if (d[k] !== undefined) body[k] = d[k];
  await ctx.call("PUT", "consent/preference-centre", body);
}

// PREF-4: branding of the hosted preference centre and the origins that may frame it.
export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  compare: [...BRANDING, ...CONSENT],
  async list(ctx) {
    const j = (await ctx.call("GET", "consent/preference-centre")) as Item | null;
    return j ? [{ ...j, name: "default" }] : [];
  },
  create: (ctx, d) => save(ctx, d),
  update: (ctx, d) => save(ctx, d),
  view: (d) => ({ ...BRANDING_DEFAULTS, ...d }),
} satisfies Adapter;

/** JSON Schema of the `preferenceCentre` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "Branding of the hosted preference centre (/preferences?org=<id>), the https origins allowed to frame it, what its consent section does and its languages (one per org).",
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
    consentMode: {
      enum: ["toggles", "handoff", "hidden"],
      description:
        "toggles (default): a switch per purpose; handoff: a link to consentHandoffUrl; hidden: no consent section.",
    },
    consentHandoffUrl: {
      type: ["string", "null"],
      pattern: "^https://",
      maxLength: 500,
    },
    scoringToggle: {
      type: "boolean",
      description:
        "Show the 'do not score me' switch (the stored preference automated_decision_opt_out) on the page. On unless false.",
    },
    defaultLocale: {
      type: ["string", "null"],
      pattern: "^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$",
      description: "Language used when the link, the token and Accept-Language name none on offer.",
    },
    strings: {
      type: "object",
      description:
        "Locale -> string key -> text (30 locales at most, 300 characters a text): rewords or translates the page and the widget.",
      maxProperties: 30,
      propertyNames: { pattern: "^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$" },
      additionalProperties: {
        type: "object",
        additionalProperties: { type: "string", minLength: 1, maxLength: 300 },
      },
    },
    purposeLabels: {
      type: "object",
      description: "Locale -> purpose -> { name, description } shown instead of the built-in name.",
      maxProperties: 30,
      propertyNames: { pattern: "^[a-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$" },
      additionalProperties: {
        type: "object",
        additionalProperties: {
          type: "object",
          required: ["name"],
          properties: {
            name: { type: "string", minLength: 1, maxLength: 80 },
            description: { type: "string", maxLength: 300 },
          },
          additionalProperties: false,
        },
      },
    },
  },
  additionalProperties: false,
};
