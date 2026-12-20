import { type Adapter, enc, type Item } from "./_lib.ts";

/** Position in the apply order: after the catalog and slots whose reasons these sentences word. */
export const order = 356;

// MK-98: the org's own sentences for explain=display profile reads and localised recommendation
// reasons. One item per locale (its name is the locale); `templates` maps a code to a text, or to
// {one, other} for a code that names a count. GET/PUT/DELETE /explain-templates.
const LOCALES = ["en", "es", "fr", "de", "it", "pt", "nl", "ja"] as const;
const MAX = 300;

type Text = string | { one?: string; other: string };
type Templates = Record<string, Text>;

/** A text with no singular form is the plain string, so YAML and live compare equal. */
const plain = (t: unknown): Text | undefined => {
  if (typeof t === "string") return t;
  if (t && typeof t === "object" && typeof (t as { other?: unknown }).other === "string") {
    const { one, other } = t as { one?: string; other: string };
    return one ? { one, other } : other;
  }
  return undefined;
};
const normalise = (v: unknown): Templates => {
  const out: Templates = {};
  const m = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  for (const code of Object.keys(m).sort()) {
    const t = plain(m[code]);
    if (t !== undefined) out[code] = t;
  }
  return out;
};

/** The body that makes the stored texts equal `want`: null removes a code the file no longer names. */
function body(
  ctx: { org?: string | undefined },
  locale: string,
  want: Templates,
  live?: Templates,
) {
  const templates: Record<string, Text | null> = { ...want };
  for (const code of Object.keys(live ?? {})) if (!(code in templates)) templates[code] = null;
  return { orgId: ctx.org, locale, templates };
}

export const kind = {
  key: (i) => i.name,
  compare: ["templates"],
  check(raw) {
    const name = raw.name;
    if (typeof name !== "string" || !(LOCALES as readonly string[]).includes(name))
      throw new Error(`explainTemplates: name is a locale, one of ${LOCALES.join(", ")}`);
    const t = raw.templates;
    if (!t || typeof t !== "object" || Array.isArray(t))
      throw new Error(`explainTemplates.${name}: templates is a map of code to text`);
    for (const [code, v] of Object.entries(t as Record<string, unknown>)) {
      const x = plain(v);
      if (x === undefined)
        throw new Error(`explainTemplates.${name}.${code}: a text, or {one, other}`);
      for (const s of typeof x === "string" ? [x] : [x.one ?? "", x.other])
        if (s.length > MAX)
          throw new Error(`explainTemplates.${name}.${code}: at most ${MAX} characters`);
    }
  },
  async list(ctx) {
    const out: Item[] = [];
    for (const locale of LOCALES) {
      const j = (await ctx.call("GET", `explain-templates?locale=${locale}`)) as {
        templates?: { code: string; override: { one?: string; other: string } | null }[];
      } | null;
      const templates: Templates = {};
      for (const t of j?.templates ?? []) {
        const x = t.override ? plain(t.override) : undefined;
        if (x !== undefined) templates[t.code] = x;
      }
      if (Object.keys(templates).length)
        out.push({ name: locale, templates: normalise(templates) });
    }
    return out;
  },
  create: async (ctx, d) =>
    void (await ctx.call("PUT", "explain-templates", body(ctx, d.name, normalise(d.templates)))),
  update: async (ctx, d, live) =>
    void (await ctx.call(
      "PUT",
      "explain-templates",
      body(ctx, d.name, normalise(d.templates), normalise(live.templates)),
    )),
  remove: async (ctx, live) =>
    void (await ctx.call("DELETE", `explain-templates?locale=${enc(live.name)}`)),
  view: (d) => ({ ...d, templates: normalise(d.templates) }),
} satisfies Adapter;

/** JSON Schema of the `explainTemplates` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "The org's own explanation sentences (MK-98), one item per locale, shown for explain=display profile reads and as the reason text of recommendations asked with a locale. `templates` maps a code (interest_events, interest_network, pref_stated, pref_inferred, segment_member, prediction, computed, aspect_derived, aspect_implied, aspect_affinity, or rec.<reason code>) to a text of at most 300 characters that uses only the {placeholders} its code allows (GET /explain-templates lists them); a code that names a count also takes {one, other}. A code left out keeps the shipped sentence.",
  items: {
    type: "object",
    required: ["name", "templates"],
    properties: {
      name: { enum: [...LOCALES], description: "The locale of these sentences." },
      templates: {
        type: "object",
        additionalProperties: {
          anyOf: [
            { type: "string", minLength: 1, maxLength: MAX },
            {
              type: "object",
              required: ["other"],
              properties: {
                one: { type: "string", maxLength: MAX },
                other: { type: "string", minLength: 1, maxLength: MAX },
              },
              additionalProperties: false,
            },
          ],
        },
      },
    },
    additionalProperties: false,
  },
};
