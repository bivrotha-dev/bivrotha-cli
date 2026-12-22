import { type Adapter, bareField, byName, enc, rowsOf, without } from "./_lib.ts";

/** The API fills in `invert: false` and `missing: 0` on a term. */
const shorten = bareField(
  "terms",
  (k, v) => (k === "invert" && v === false) || (k === "missing" && v === 0),
);

/** Position in the apply order (after the computed traits, audiences and predictions its terms read). */
export const order = 201;

// MK-23: scores defined by a formula of weighted terms, bands and an optional aspect fill.
export const kind = {
  after: ["audiences", "computedTraits", "predictions"],
  key: byName,
  compare: ["purpose", "scope", "terms", "bands", "aspect", "bandValues"],
  view: shorten,
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "scores")).map((r) =>
      shorten({
        ...without(r, "trait", "bandTrait", "profiles", "bandCounts"),
        name: String(r.name),
      }),
    );
  },
  create: (ctx, d) => put(ctx, d),
  update: (ctx, d) => put(ctx, d),
  remove: async (ctx, l) => void (await ctx.call("DELETE", `scores/${enc(String(l.name))}`)),
} satisfies Adapter;

const put = async (ctx: Parameters<Adapter["create"]>[0], d: Parameters<Adapter["create"]>[1]) => {
  const { name, ...spec } = d;
  await ctx.call("PUT", `scores/${enc(String(name))}`, { orgId: ctx.org, ...spec });
};

/** JSON Schema of the `scores` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Scores defined by a formula (MK-23): weighted terms over a trait, a computed trait, an audience or another score, each turned into 0..1; the score is the weighted mean and its band the first band it is below. At most 20 scores per org and 20 terms per score; the name is shared with predictions.",
  items: {
    type: "object",
    required: ["name", "terms", "bands"],
    additionalProperties: false,
    properties: {
      name: { type: "string", pattern: "^[A-Za-z0-9_]{1,64}$" },
      purpose: { $ref: "#/$defs/purpose" },
      scope: {
        enum: ["profile"],
        description: "What is scored: the person (groups are not available yet).",
      },
      terms: {
        type: "array",
        minItems: 1,
        maxItems: 20,
        items: {
          type: "object",
          required: ["id", "weight", "input", "transform"],
          additionalProperties: false,
          properties: {
            id: { type: "string", pattern: "^[A-Za-z0-9_]{1,64}$" },
            weight: { type: "number", exclusiveMinimum: 0 },
            input: {
              type: "object",
              required: ["type"],
              description:
                "{type: trait, path} | {type: computed, name} | {type: audience, audienceId} | {type: prediction, model}",
              properties: {
                type: { enum: ["trait", "computed", "audience", "prediction"] },
                path: { type: "string" },
                name: { type: "string" },
                audienceId: { type: "string", format: "uuid" },
                model: { type: "string" },
              },
            },
            transform: {
              type: "object",
              required: ["type"],
              description:
                "{type: linear, min, max} (min and below 0, max and above 1) | {type: step, op, value} | {type: present}",
              properties: {
                type: { enum: ["linear", "step", "present"] },
                min: { type: "number" },
                max: { type: "number" },
                op: { type: "string" },
                value: {},
              },
            },
            invert: { type: "boolean", description: "The term counts as 1 minus its value." },
            missing: {
              type: "number",
              minimum: 0,
              maximum: 1,
              description: "The term's value when the input holds nothing (not inverted).",
            },
          },
        },
      },
      bands: {
        type: "array",
        minItems: 2,
        maxItems: 7,
        description:
          "Ascending; a score below `below` is in the band; the last band has no `below`.",
        items: {
          type: "object",
          required: ["name"],
          additionalProperties: false,
          properties: {
            name: { type: "string", pattern: "^[a-z_]{1,32}$" },
            below: { type: "number", exclusiveMinimum: 0, maximum: 1 },
          },
        },
      },
      aspect: { type: "string", description: "An enum aspect the band fills as a derived value." },
      bandValues: {
        type: "object",
        additionalProperties: { type: "string" },
        description: "Band name -> the aspect value it fills.",
      },
    },
  },
};
