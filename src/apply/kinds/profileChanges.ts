import type { Adapter, Ctx } from "./_lib.ts";

/** Position in the apply order; a new kind picks a free number. */
export const order = 356;

// PF-94: what makes the profile change feed record a change. One per org: GET/PUT
// /profiles/changes/settings. A field left out has its default.
const MODES = ["delta", "band", "percentile"] as const;
const DEFAULTS = {
  interestThreshold: 0.5,
  scoreDelta: 0.1,
  scoreMoveMode: "delta",
  scorePercentileDelta: 10,
  // AJ-65: per-model rules by model name; a file that leaves it out has none (an applied map is removed)
  models: {},
  // PF-106: thresholds by node-id prefix and the change kinds the org does not record
  interestRules: [],
  kindsDisabled: [],
} as const;
const FIELDS = Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[];

const inRange = (v: unknown, hi: number) =>
  typeof v === "number" && Number.isFinite(v) && v > 0 && v <= hi;

export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  compare: FIELDS,
  check(raw) {
    if (raw.interestThreshold !== undefined && !inRange(raw.interestThreshold, 1))
      throw new Error("profileChanges: interestThreshold must be above 0 and at most 1");
    if (raw.scoreDelta !== undefined && !inRange(raw.scoreDelta, 1))
      throw new Error("profileChanges: scoreDelta must be above 0 and at most 1");
    if (raw.scorePercentileDelta !== undefined && !inRange(raw.scorePercentileDelta, 100))
      throw new Error("profileChanges: scorePercentileDelta must be above 0 and at most 100");
    if (
      raw.scoreMoveMode !== undefined &&
      !(MODES as readonly unknown[]).includes(raw.scoreMoveMode)
    )
      throw new Error(`profileChanges: scoreMoveMode must be one of ${MODES.join(", ")}`);
    if (raw.models !== undefined) checkModels(raw.models);
    if (raw.scoreDeltas !== undefined) checkScoreDeltas(raw.scoreDeltas);
    if (raw.interestRules !== undefined) checkRules(raw.interestRules);
    if (raw.kindsDisabled !== undefined) checkKinds(raw.kindsDisabled);
  },
  async list(ctx) {
    const j = (await ctx.call("GET", "profiles/changes/settings")) as Record<
      string,
      unknown
    > | null;
    return j ? [{ name: "default", ...DEFAULTS, ...pick(j) }] : [];
  },
  create: (ctx, d) => put(ctx, d),
  update: (ctx, d) => put(ctx, d),
  // the fields a file leaves out are at their defaults, so a partial file is still in sync
  view: (d) => ({ ...d, ...DEFAULTS, ...pick(fold(d)) }),
} satisfies Adapter;

/** `models`: { <model>: { scoreDelta?, bands? } }, as the API checks it. */
function checkModels(models: unknown): void {
  if (!models || typeof models !== "object" || Array.isArray(models))
    throw new Error("profileChanges: models must be an object of model name to rule");
  for (const [name, rule] of Object.entries(models)) {
    const where = `profileChanges: models.${name}`;
    if (!rule || typeof rule !== "object" || Array.isArray(rule))
      throw new Error(`${where} must be {scoreDelta?, bands?}`);
    const r = rule as Record<string, unknown>;
    for (const k of Object.keys(r))
      if (k !== "scoreDelta" && k !== "bands") throw new Error(`${where}: unknown field ${k}`);
    if (r.scoreDelta === undefined && r.bands === undefined)
      throw new Error(`${where} needs scoreDelta, bands or both`);
    if (r.scoreDelta !== undefined && !inRange(r.scoreDelta, 1))
      throw new Error(`${where}.scoreDelta must be above 0 and at most 1`);
    if (r.bands !== undefined) {
      const b = r.bands;
      if (
        !Array.isArray(b) ||
        b.length < 1 ||
        b.length > 4 ||
        b.some(
          (v, i) =>
            typeof v !== "number" || !(v >= 0 && v <= 1) || (i > 0 && v <= (b[i - 1] as number)),
        )
      )
        throw new Error(`${where}.bands must be 1 to 4 ascending numbers from 0 to 1`);
    }
  }
}

/** `scoreDeltas: {m: 0.05}` is the shorthand for `models.m.scoreDelta`: folded in before anything is compared or sent; `kindsDisabled` is sorted. */
function fold(d: Record<string, unknown>): Record<string, unknown> {
  const { scoreDeltas, ...first } = d;
  // the server keeps the kinds sorted and without duplicates
  const rest = Array.isArray(first.kindsDisabled)
    ? { ...first, kindsDisabled: [...new Set(first.kindsDisabled as string[])].sort() }
    : first;
  if (!scoreDeltas || typeof scoreDeltas !== "object") return rest;
  const models = {
    ...((rest.models as Record<string, Record<string, unknown>> | undefined) ?? {}),
  };
  for (const [m, delta] of Object.entries(scoreDeltas as Record<string, unknown>))
    models[m] = { ...(models[m] ?? {}), scoreDelta: delta };
  return { ...rest, models };
}

/** `scoreDeltas`: { <model>: delta }, each above 0 and at most 1. */
function checkScoreDeltas(v: unknown): void {
  if (!v || typeof v !== "object" || Array.isArray(v))
    throw new Error("profileChanges: scoreDeltas must be an object of model name to delta");
  for (const [m, d] of Object.entries(v))
    if (!inRange(d, 1))
      throw new Error(`profileChanges: scoreDeltas.${m} must be above 0 and at most 1`);
}

/** `interestRules`: [{ prefix, threshold }], at most 100, each prefix once; a null threshold never records the node. */
function checkRules(v: unknown): void {
  if (!Array.isArray(v) || v.length > 100)
    throw new Error("profileChanges: interestRules must be a list of at most 100 rules");
  const seen = new Set<string>();
  for (const [i, r] of v.entries()) {
    const where = `profileChanges: interestRules[${i}]`;
    if (!r || typeof r !== "object" || Array.isArray(r))
      throw new Error(`${where} must be {prefix, threshold}`);
    const o = r as Record<string, unknown>;
    for (const k of Object.keys(o))
      if (k !== "prefix" && k !== "threshold") throw new Error(`${where}: unknown field ${k}`);
    if (typeof o.prefix !== "string" || !/^[a-z0-9_./> -]{1,128}$/.test(o.prefix))
      throw new Error(`${where}.prefix must be 1 to 128 characters of a-z 0-9 _ . / > - and space`);
    if (seen.has(o.prefix)) throw new Error(`${where}.prefix ${o.prefix} appears twice`);
    seen.add(o.prefix);
    if (o.threshold !== null && !inRange(o.threshold, 1))
      throw new Error(`${where}.threshold must be above 0 and at most 1, or null to never record`);
  }
}

function checkKinds(v: unknown): void {
  if (!Array.isArray(v) || v.some((k) => typeof k !== "string" || !/^[a-z_]{1,64}$/.test(k)))
    throw new Error("profileChanges: kindsDisabled must be a list of change kind names");
}

const pick = (o: Record<string, unknown>) =>
  Object.fromEntries(FIELDS.filter((f) => o[f] !== undefined).map((f) => [f, o[f]]));

async function put(ctx: Ctx, d: Record<string, unknown>) {
  await ctx.call("PUT", "profiles/changes/settings", {
    orgId: ctx.org,
    ...DEFAULTS,
    ...pick(fold(d)),
  });
}

/** JSON Schema of the `profileChanges` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "What makes the profile change feed record a change (PF-94), one per org: PUT /profiles/changes/settings. score_moved fires for a person's first score, then by scoreMoveMode: delta (the score moved by scoreDelta), band (the percentile band changed) or percentile (the percentile moved by scorePercentileDelta points). A field left out has its default.",
  properties: {
    interestThreshold: {
      type: "number",
      exclusiveMinimum: 0,
      maximum: 1,
      description:
        "An interest crossing it upwards records interest_crossed, and falling under it interest_dropped (default 0.5).",
    },
    interestRules: {
      type: "array",
      maxItems: 100,
      description:
        "PF-106: thresholds by node-id prefix; the longest matching prefix decides, no match = interestThreshold. A null threshold means the node never records a change. Left out: none.",
      items: {
        type: "object",
        required: ["prefix", "threshold"],
        properties: {
          prefix: { type: "string", pattern: "^[a-z0-9_./> -]{1,128}$" },
          threshold: { type: ["number", "null"], exclusiveMinimum: 0, maximum: 1 },
        },
        additionalProperties: false,
      },
    },
    scoreDeltas: {
      type: "object",
      description:
        "PF-106: `{<model>: delta}`, the shorthand for models.<model>.scoreDelta; merged into `models`.",
      additionalProperties: { type: "number", exclusiveMinimum: 0, maximum: 1 },
    },
    kindsDisabled: {
      type: "array",
      description:
        "PF-106: change kinds the org does not record at all (interest_dropped, interest_crossed, ...). Left out: every kind is recorded.",
      items: { type: "string" },
      uniqueItems: true,
    },
    scoreDelta: {
      type: "number",
      exclusiveMinimum: 0,
      maximum: 1,
      description: "scoreMoveMode delta: the score moved by at least this much (default 0.1).",
    },
    scoreMoveMode: {
      type: "string",
      enum: [...MODES],
      description: "What makes a score_moved change (default delta).",
    },
    scorePercentileDelta: {
      type: "number",
      exclusiveMinimum: 0,
      maximum: 100,
      description: "scoreMoveMode percentile: points of percentile (default 10).",
    },
    models: {
      type: "object",
      description:
        "Per-model rules by model name (AJ-65), in place of the org's rule for that model: scoreDelta (the score moved by this much) and bands (1 to 4 ascending cut values; a change is also recorded when the score crosses one and names fromBand and toBand). Every name must be an active model (a prediction in the file or the org). Left out: no per-model rules.",
      additionalProperties: {
        type: "object",
        properties: {
          scoreDelta: { type: "number", exclusiveMinimum: 0, maximum: 1 },
          bands: {
            type: "array",
            minItems: 1,
            maxItems: 4,
            items: { type: "number", minimum: 0, maximum: 1 },
          },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};
