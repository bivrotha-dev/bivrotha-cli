import type { Adapter, Ctx, Item } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 255;

// MK-45: how much each event counts toward taste, popularity and the learned model, per org.
// One per org: GET/PUT /recommend/settings. An entry left out is the published default.
const CONSUMERS = ["taste", "popularity", "learned"] as const;
const EVENTS = [
  "item_viewed",
  "item_shared",
  "item_saved",
  "item_added",
  "offer_made",
  "bid_placed",
  "purchase",
] as const;
/** The half-life the engine uses for popularity and co-visit counts when the org sets none. */
const HALF_LIFE_DAYS = 7;

type Table = Record<string, number>;
type Weights = Record<string, Table>;

const tables = (v: unknown): Weights =>
  v && typeof v === "object" ? (v as Record<string, Table | undefined> as Weights) : {};

/** Consumers with at least one entry, entries in the published order: the form plan compares. */
const normalise = (w: Weights): Weights => {
  const out: Weights = {};
  for (const c of CONSUMERS) {
    const t = w[c] ?? {};
    const entries = EVENTS.filter((e) => typeof t[e] === "number").map(
      (e) => [e, t[e] as number] as const,
    );
    if (entries.length) out[c] = Object.fromEntries(entries);
  }
  return out;
};

export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  compare: ["signalWeights", "sizeSystem", "halfLifeDays", "impressionMemory"],
  check(raw) {
    const w = tables(raw.signalWeights);
    for (const c of Object.keys(w))
      if (!(CONSUMERS as readonly string[]).includes(c))
        throw new Error(
          `recommend_settings: signalWeights.${c} is not a consumer; one of ${CONSUMERS.join(", ")}`,
        );
    for (const c of CONSUMERS)
      for (const [e, v] of Object.entries(w[c] ?? {})) {
        if (!(EVENTS as readonly string[]).includes(e))
          throw new Error(
            `recommend_settings: signalWeights.${c}.${e} is not an event with a weight; one of ${EVENTS.join(", ")}`,
          );
        if (typeof v !== "number" || !Number.isFinite(v) || v < 0 || v > 20)
          throw new Error(
            `recommend_settings: signalWeights.${c}.${e} must be a number from 0 to 20`,
          );
      }
    if (raw.impressionMemory !== undefined && typeof raw.impressionMemory !== "boolean")
      throw new Error("recommend_settings: impressionMemory must be true or false");
    const h = raw.halfLifeDays;
    if (h !== undefined && !(typeof h === "number" && Number.isInteger(h) && h >= 1 && h <= 365))
      throw new Error("recommend_settings: halfLifeDays must be a whole number from 1 to 365");
  },
  async list(ctx, desired) {
    const j = (await ctx.call("GET", "recommend/settings")) as {
      signalWeights?: Weights;
      defaults?: Weights;
      sizeSystem?: string | null;
      halfLifeDays?: number | null;
      impressionMemory?: boolean;
    } | null;
    if (!j) return [];
    // Only what the org changed, plus whatever the file names: an entry at its default is the same
    // as no entry, so a file that spells a default out is still in sync.
    const named = tables(desired[0]?.signalWeights);
    const own: Weights = {};
    for (const c of CONSUMERS)
      for (const e of EVENTS) {
        const v = j.signalWeights?.[c]?.[e];
        if (typeof v !== "number") continue;
        if (v !== j.defaults?.[c]?.[e] || named[c]?.[e] !== undefined) {
          own[c] ??= {};
          own[c][e] = v;
        }
      }
    return [
      {
        name: "default",
        signalWeights: normalise(own),
        sizeSystem: j.sizeSystem ?? null,
        halfLifeDays: j.halfLifeDays ?? HALF_LIFE_DAYS,
        impressionMemory: j.impressionMemory === true,
      },
    ];
  },
  create: (ctx, d) => put(ctx, d, undefined),
  update: (ctx, d, live) => put(ctx, d, live),
  view: (d) => ({
    ...d,
    signalWeights: normalise(tables(d.signalWeights)),
    sizeSystem: d.sizeSystem ?? null,
    halfLifeDays: d.halfLifeDays ?? HALF_LIFE_DAYS,
    impressionMemory: d.impressionMemory === true,
  }),
} satisfies Adapter;

/** PUT merges per entry and `null` resets one, so the body names every entry that must go back to the default. */
async function put(ctx: Ctx, d: Item, live: Item | undefined) {
  const want = normalise(tables(d.signalWeights));
  const have = normalise(tables(live?.signalWeights));
  const signalWeights: Record<string, Record<string, number | null>> = {};
  for (const c of CONSUMERS) {
    const table: Record<string, number | null> = { ...want[c] };
    for (const e of Object.keys(have[c] ?? {})) if (!(e in table)) table[e] = null;
    if (Object.keys(table).length) signalWeights[c] = table;
  }
  await ctx.call("PUT", "recommend/settings", {
    orgId: ctx.org,
    signalWeights,
    sizeSystem: d.sizeSystem ?? null,
    halfLifeDays: d.halfLifeDays ?? null,
    impressionMemory: d.impressionMemory === true,
  });
}

const weights = (text: string) => ({
  type: "object",
  description: text,
  additionalProperties: false,
  properties: Object.fromEntries(
    EVENTS.map((e) => [e, { type: "number", minimum: 0, maximum: 20 }]),
  ),
});

/** JSON Schema of the `recommend_settings` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "Signal weights (MK-45), one per org: how much each event counts toward taste (interests), popularity (popular, popular_in_segment, trending inputs) and the learned model, and the default size system. PUT /recommend/settings. An event left out has its published default (GET /recommend/settings `defaults`), so the file lists only what the org changes; an entry removed from the file returns to its default.",
  properties: {
    signalWeights: {
      type: "object",
      additionalProperties: false,
      properties: {
        taste: weights("Weights of the events in a person's interests."),
        popularity: weights("Weights of the events in popular and popular_in_segment."),
        learned: weights("Weights of the events when the lookalike model trains."),
      },
    },
    sizeSystem: {
      type: "string",
      minLength: 1,
      maxLength: 64,
      description: "The org's default size system.",
    },
    halfLifeDays: {
      type: "integer",
      minimum: 1,
      maximum: 365,
      description: `Half-life of popularity and co-visit counts in days (default ${HALF_LIFE_DAYS}).`,
    },
    impressionMemory: {
      type: "boolean",
      description:
        "Keep, per person and item, how often an item was shown and whether it was clicked, for 30 days, so a slot's rules.fatigue works (RC-68). Default false; turning it off deletes what was kept.",
    },
  },
  additionalProperties: false,
};
