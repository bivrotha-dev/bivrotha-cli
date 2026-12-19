import { type Adapter, byName, enc, rowsOf } from "./_lib.ts";

/** Position in the apply order: before anything that sends traits under these keys. */
export const order = 295;

// PF-47: the aspects an org defines for itself. The item's name is its key, x.<name>.
const FIELDS = [
  "label",
  "description",
  "type",
  "values",
  "unit",
  "cardinality",
  "pii",
  "sensitivity",
  "category",
  "explicitConsent",
  "sources",
  "halfLifeDays",
  "purposes",
  "relations",
  "inferable",
] as const;

type K = Record<string, unknown>;
const sorted = <T>(v: unknown, by: (x: T) => string): T[] | null =>
  Array.isArray(v) ? [...(v as T[])].sort((a, b) => by(a).localeCompare(by(b))) : null;
const rel = (r: K) => `${String(r.type)}>${String(r.to)}`;
/** The API's defaults filled in and a stable order, so YAML and live compare equal. */
const view = (d: K): K => {
  const sensitivity = (d.sensitivity as string | undefined) ?? "standard";
  const type = d.type as string;
  return {
    label: d.label,
    description: d.description ?? "",
    type,
    values: sorted<string>(d.values, String) ?? null,
    unit: d.unit ?? null,
    cardinality:
      d.cardinality ?? (["multi_enum", "array", "entity_list"].includes(type) ? "many" : "one"),
    pii: d.pii ?? "none",
    sensitivity,
    category: d.category ?? null,
    explicitConsent: sensitivity === "special" ? true : (d.explicitConsent ?? false),
    sources: sorted<string>(d.sources, String) ?? ["observed"],
    halfLifeDays: d.halfLifeDays ?? null,
    purposes: d.purposes
      ? sorted<string>(d.purposes, String)
      : // the API's default purposes by sensitivity
        sensitivity === "special"
        ? ["personalization_site"]
        : sensitivity === "sensitive"
          ? ["analytics", "personalization_site"]
          : ["analytics", "measurement", "personalization_site"],
    relations: (sorted<K>(d.relations, rel) ?? []).map((r) => ({
      type: r.type,
      to: r.to,
      ...(r.weight === undefined ? {} : { weight: r.weight }),
    })),
    inferable: d.inferable ?? true,
  };
};

/** A write: the item without its name, the key travels in the path. */
const body = (d: K): K =>
  Object.fromEntries(FIELDS.filter((f) => d[f] !== undefined).map((f) => [f, d[f]]));

export const kind = {
  key: byName,
  compare: [...FIELDS],
  async list(ctx) {
    const items: K[] = [];
    let cursor: string | undefined;
    do {
      const j = (await ctx.call(
        "GET",
        `aspects/custom?limit=100${cursor ? `&cursor=${enc(cursor)}` : ""}`,
      )) as { items?: unknown[]; nextCursor?: string | null } | null;
      items.push(...rowsOf(j?.items ?? []));
      cursor = j?.nextCursor ?? undefined;
    } while (cursor);
    return items.map((r) => ({ ...view(r), name: String(r.key) }));
  },
  view: (d) => ({ ...view(d), name: d.name }),
  create: async (ctx, d) =>
    void (await ctx.call("PUT", `aspects/custom/${enc(d.name)}`, view(body(d)))),
  update: async (ctx, d) =>
    void (await ctx.call("PUT", `aspects/custom/${enc(d.name)}`, view(body(d)))),
  remove: async (ctx, l) => void (await ctx.call("DELETE", `aspects/custom/${enc(l.name)}`)),
} satisfies Adapter;

const slug = "^[a-z0-9_]{1,64}$";

/** JSON Schema of the `customAspects` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Aspects your org defines for itself (PF-47), named x.<name>: they get a type check, purposes, consent, decay and lookalike like the standard ones, and never reach network vectors. The type cannot change; removing an item stops the mapping and leaves stored values as plain traits.",
  items: {
    type: "object",
    required: ["name", "label", "type"],
    additionalProperties: false,
    properties: {
      name: { type: "string", pattern: "^x\\.[a-z0-9_]{1,64}$", description: "The key, x.<name>." },
      label: { type: "string", minLength: 1, maxLength: 200 },
      description: { type: "string", maxLength: 2000 },
      type: {
        enum: [
          "string",
          "integer",
          "number",
          "boolean",
          "date",
          "datetime",
          "enum",
          "multi_enum",
          "money",
          "ratio",
          "score",
          "range",
          "array",
          "map",
          "object",
          "id",
          "entity_list",
        ],
      },
      values: {
        type: ["array", "null"],
        items: { type: "string", pattern: slug },
        maxItems: 200,
        description: "Members of an enum or multi_enum aspect.",
      },
      unit: { type: ["string", "null"], maxLength: 32 },
      cardinality: { enum: ["one", "many"] },
      pii: { enum: ["none", "indirect", "direct"] },
      sensitivity: { enum: ["standard", "personal", "sensitive", "special"] },
      category: { type: ["string", "null"], pattern: slug },
      explicitConsent: { type: "boolean" },
      sources: {
        type: "array",
        minItems: 1,
        items: {
          enum: [
            "declared",
            "observed",
            "inferred",
            "derived",
            "third_party",
            "system",
            "measured",
          ],
        },
      },
      halfLifeDays: { type: ["integer", "null"], minimum: 1, maximum: 3650 },
      purposes: {
        type: "array",
        minItems: 1,
        items: {
          enum: ["security", "analytics", "personalization_site", "measurement", "advertising"],
        },
        description:
          "Never a network or licensing purpose: an org's own key has no meaning outside the org.",
      },
      relations: {
        type: "array",
        maxItems: 50,
        items: {
          type: "object",
          required: ["type", "to"],
          additionalProperties: false,
          properties: {
            type: {
              enum: [
                "derived_from",
                "aggregates",
                "part_of",
                "refines",
                "implies",
                "requires",
                "gated_by",
                "constrains",
                "conflicts_with",
                "correlates_with",
                "influences",
                "predicts",
                "triggers",
                "precedes",
                "supersedes",
                "validates",
                "enriches",
              ],
            },
            to: { type: "string", description: "A standard key or another x.<name> of the org." },
            weight: {
              type: "number",
              minimum: -1,
              maximum: 1,
              description: "Required for correlates_with, influences and predicts; none otherwise.",
            },
          },
        },
      },
      inferable: { type: "boolean" },
    },
  },
} as const;
