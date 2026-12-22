import type { Adapter, Ctx, Item } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 148;

/** The settings of GET and PUT /lookalike/config; the PUT body is strict, so nothing else is sent. */
const FIELDS = [
  "k",
  "horizonDays",
  "outcomes",
  "outcomeEvents",
  "networkOptIn",
  "blockWeights",
  "dpEpsilon",
  "propertyIds",
  "interestContext",
  "ltvStream",
] as const;

const pick = (o: Record<string, unknown>) =>
  Object.fromEntries(FIELDS.filter((f) => o[f] !== undefined).map((f) => [f, o[f]]));

/** The one document of the org. */
const read = async (ctx: Ctx) =>
  ((await ctx.call("GET", "lookalike/config")) ?? {}) as Record<string, unknown>;

/**
 * PUT /lookalike/config keeps a field the body leaves out, but the body is strict about the fields it
 * has, so the whole document is sent: what the live config holds, then what the file states.
 */
async function put(ctx: Ctx, d: Item) {
  const live = pick(await read(ctx));
  const stated = pick(d);
  const body = {
    ...live,
    ...stated,
    // partial block weights are relative to the live ones
    ...(stated.blockWeights
      ? { blockWeights: { ...(live.blockWeights as object), ...(stated.blockWeights as object) } }
      : {}),
  };
  // the org rides in the query (call adds it); this route's body takes no orgId
  await ctx.call("PUT", "lookalike/config", body);
}

// MK-4, RC-61: the lookalike settings, one document per org (k, horizon, outcomes, block weights,
// differential-privacy epsilon, network opt-in, the properties with an index of their own).
export const kind = {
  singleton: true,
  key: () => "default",
  label: () => "default",
  compare: [...FIELDS],
  async list(ctx, desired) {
    const live = pick(await read(ctx));
    // block weights may be stated in part: compare the blocks the file names
    const named = (desired[0]?.blockWeights ?? undefined) as Record<string, unknown> | undefined;
    if (named && live.blockWeights)
      live.blockWeights = Object.fromEntries(
        Object.entries(live.blockWeights as Record<string, unknown>).filter(([b]) => b in named),
      );
    return [{ ...live, name: "default" }];
  },
  view: (d) => ({
    ...d,
    ...(Array.isArray(d.propertyIds)
      ? { propertyIds: [...(d.propertyIds as string[])].map((p) => p.toLowerCase()) }
      : {}),
  }),
  create: put,
  update: put,
} satisfies Adapter;

/** JSON Schema of the `lookalike` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  additionalProperties: false,
  description:
    "The lookalike settings of the org (one document; a map, not a list). PUT /lookalike/config: k at least 50, horizon 7 to 180 days, outcomes, block weights (partial and relative), differential-privacy epsilon, network opt-in (needs a property in network or collab sharing mode). A field the file leaves out keeps its live value. Changed block weights queue a rebuild of the index.",
  properties: {
    k: { type: "integer", minimum: 50 },
    horizonDays: { type: "integer", minimum: 7, maximum: 180 },
    outcomes: { type: "array", minItems: 1, items: { type: "string" } },
    outcomeEvents: {
      type: "array",
      maxItems: 10,
      items: { type: "string", minLength: 1, maxLength: 64 },
      description:
        "Events whose rate among the similar visitors an answer reports as eventRates (outcome event_rates), at most 10, each once. Changing the list queues a rebuild.",
    },
    networkOptIn: { type: "boolean" },
    blockWeights: {
      type: "object",
      description:
        "Relative weights of the feature blocks; a block the file leaves out keeps its weight.",
      additionalProperties: { type: "number", minimum: 0 },
    },
    dpEpsilon: { type: ["number", "null"], exclusiveMinimum: 0 },
    propertyIds: {
      type: "array",
      maxItems: 20,
      items: { type: "string", format: "uuid" },
      description: "Properties that get a site index of their own.",
    },
    interestContext: { type: "string" },
  },
};
