import type { Adapter } from "./_lib.ts";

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
  view: (d) => ({ ...d, ...DEFAULTS, ...pick(d) }),
} satisfies Adapter;

const pick = (o: Record<string, unknown>) =>
  Object.fromEntries(FIELDS.filter((f) => o[f] !== undefined).map((f) => [f, o[f]]));

async function put(ctx: Parameters<typeof kind.create>[0], d: Record<string, unknown>) {
  await ctx.call("PUT", "profiles/changes/settings", { orgId: ctx.org, ...DEFAULTS, ...pick(d) });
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
      description: "An interest crossing it upwards records interest_crossed (default 0.5).",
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
  },
  additionalProperties: false,
};
