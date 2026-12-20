import { type Adapter, byName, type Ctx, enc, type Item, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 270;

// PREF-3: custom preference keys, and the settings rows of standard keys (presentation, limits,
// inference; PF-79, PF-78). A standard key's type is built in: only its settings are managed here.
const FIELDS = [
  "type",
  "allowed",
  "description",
  "match",
  "label",
  "labels",
  "displayGroup",
  "order",
  "maxItems",
  "fields",
  "infer",
  "minScore",
];

export const kind = {
  key: byName,
  compare: FIELDS,
  async list(ctx) {
    const j = (await ctx.call("GET", "preferences/definitions")) as {
      custom?: unknown[];
      standard?: Record<string, Record<string, unknown>>;
    } | null;
    const settings = (r: Record<string, unknown>) =>
      (r.settings ?? {}) as { configured?: boolean; infer?: unknown; minScore?: unknown };
    const view = (r: Record<string, unknown>, standard: boolean): Item => ({
      name: String(r.key),
      type: r.type,
      ...(standard ? {} : { allowed: r.allowed ?? [], match: r.match ?? null }),
      description: standard ? "" : (r.description ?? ""),
      label: r.label ?? "",
      labels: r.labels ?? {},
      displayGroup: r.displayGroup ?? "",
      order: r.order ?? 0,
      maxItems: r.maxItems ?? null,
      fields: r.fields ?? null,
      // the API answers the effective inference of a standard key; the file holds what was set
      infer: standard ? (settings(r).infer ?? null) : null,
      minScore: standard ? (settings(r).minScore ?? null) : null,
    });
    // standard keys appear only when they carry a settings row
    const std = Object.entries(j?.standard ?? {})
      .filter(([, v]) => settings(v).configured === true)
      .map(([key, v]) => view({ ...v, key }, true));
    return [...rowsOf(j?.custom ?? []).map((r) => view(r, false)), ...std];
  },
  create: (ctx, d) => put(ctx, d),
  update: (ctx, d) => put(ctx, d),
  // Never purges by itself: a key that still has stored values answers 409 and the apply fails with
  // it, unless `apply --purge-preferences` asks for the values to go (customer data is never deleted
  // silently).
  remove: async (ctx, l) =>
    void (await ctx.call(
      "DELETE",
      `preferences/definitions?key=${enc(l.name)}${ctx.purgePreferences ? "&purge=1" : ""}`,
    )),
} satisfies Adapter;

// A definition without `match` clears it (the API replaces the definition), so the file is the truth.
async function put(ctx: Ctx, d: Item) {
  await ctx.call("PUT", `preferences/definitions${ctx.purgePreferences ? "?purge=1" : ""}`, {
    key: d.name,
    ...(d.type === undefined ? {} : { type: d.type }),
    allowed: d.allowed ?? [],
    description: d.description ?? "",
    match: d.match ?? null,
    label: d.label ?? "",
    labels: d.labels ?? {},
    displayGroup: d.displayGroup ?? "",
    order: d.order ?? 0,
    maxItems: d.maxItems ?? null,
    fields: d.fields ?? null,
    infer: d.infer ?? null,
    minScore: d.minScore ?? null,
  });
}

/** JSON Schema of the `preferenceDefinitions` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description: "Custom preference keys (PREF-3). Standard keys are built in.",
  items: {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        pattern: "^[a-z][a-z0-9_]{0,63}$",
      },
      type: {
        enum: [
          "string",
          "number",
          "boolean",
          "string_list",
          "enum",
          "enum_list",
          "price_band",
          "topic_matrix",
          "timestamp",
          "number_range",
          "object_list",
          "price_band_list",
          "size_list",
        ],
        description:
          "Required for a custom key. A standard key (size, brand, category, ...) may omit it or repeat its built-in type; it then holds presentation, maxItems and inference settings only.",
      },
      label: {
        type: "string",
        maxLength: 120,
        description: "What the preference centre calls the key.",
      },
      labels: {
        type: "object",
        description: "BCP 47 language tag -> label (at most 50 languages).",
        maxProperties: 50,
        additionalProperties: { type: "string", minLength: 1, maxLength: 120 },
      },
      displayGroup: {
        type: "string",
        maxLength: 64,
        description: "Heading the preference centre lists the key under.",
      },
      order: { type: "integer", minimum: -1000000, maximum: 1000000 },
      maxItems: {
        type: ["integer", "null"],
        minimum: 1,
        maximum: 100,
        description: "List types only: most entries a value may hold (default 100).",
      },
      fields: {
        type: ["array", "null"],
        minItems: 1,
        maxItems: 20,
        description: "object_list only: the declared fields of one entry.",
        items: {
          type: "object",
          required: ["name", "type"],
          additionalProperties: false,
          properties: {
            name: { type: "string", pattern: "^[a-z][a-z0-9_]{0,63}$" },
            type: { enum: ["string", "number", "boolean", "enum"] },
            allowed: {
              type: "array",
              maxItems: 200,
              items: { type: "string", minLength: 1, maxLength: 256 },
            },
            required: { type: "boolean" },
            label: { type: "string", maxLength: 120 },
            labels: { type: "object", additionalProperties: { type: "string", maxLength: 120 } },
          },
        },
      },
      infer: {
        enum: ["off", "from_interest", null],
        description:
          "category, brand and size only: read the value from the person's interests when nothing is stored. Unset: category from_interest, brand and size off.",
      },
      minScore: {
        type: ["number", "null"],
        minimum: 0,
        maximum: 1,
        description: "With infer: the lowest interest score that is used (default 0).",
      },
      allowed: {
        type: "array",
        items: {
          type: "string",
          minLength: 1,
          maxLength: 256,
        },
        maxItems: 200,
      },
      description: {
        type: "string",
        maxLength: 500,
      },
      match: {
        type: ["object", "null"],
        description:
          "Binds the key to an item field so recommend can rank by it: items whose field equals a stated value are lifted (x 1 + weight, default 0.5) with mode filter, kept only when they match, or with mode exclude (a string_list or enum_list key) removed, with or without consent.",
        required: ["field", "mode"],
        additionalProperties: false,
        properties: {
          field: {
            type: "string",
            pattern: "^(id|brand|category|owner|locale|currency|attributes\\.[^\\s.]+)$",
          },
          mode: { enum: ["lift", "filter", "exclude"] },
          weight: { type: "number", minimum: 0, maximum: 5 },
        },
      },
    },
  },
};
