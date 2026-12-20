import type { Adapter, Ctx } from "./_lib.ts";

/** Position in the apply order; a new kind picks a free number. */
export const order = 357;

// PF-33, PF-34, PF-37: how the org's interests are built. One per org: GET/PUT /interests/settings.
// A field a file leaves out has its default, so it is sent as null (the API's merge-patch puts it
// back); the two maps merge by key on the server, so the keys the file does not name are removed.
const DEFAULTS = {
  eventWeights: {},
  defaultEventWeight: 1,
  halfLifeDays: {},
  defaultPrivateHalfLifeDays: 90,
  purchaseEvents: ["purchase"],
  afterPurchase: [],
  defaultAfterPurchase: "boost",
  interestAttributes: [{ attribute: "category" }, { attribute: "brand" }],
} as const;
const FIELDS = Object.keys(DEFAULTS) as (keyof typeof DEFAULTS)[];
const MAPS = ["eventWeights", "halfLifeDays"] as const;
const MODES = ["boost", "neutral", "satisfied"] as const;

const num = (v: unknown, lo: number, hi: number) =>
  typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi;
const int = (v: unknown, lo: number, hi: number) => num(v, lo, hi) && Number.isInteger(v);
const obj = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

function checkMap(name: string, v: unknown, ok: (x: unknown) => boolean, what: string): void {
  if (!obj(v)) throw new Error(`interestSettings: ${name} must be an object`);
  for (const [k, x] of Object.entries(v))
    if (!ok(x)) throw new Error(`interestSettings: ${name}.${k} must be ${what}`);
}

function checkAfterPurchase(v: unknown): void {
  if (!Array.isArray(v) || v.length > 200)
    throw new Error("interestSettings: afterPurchase must be a list of at most 200 rules");
  for (const [i, r] of v.entries()) {
    const where = `interestSettings: afterPurchase[${i}]`;
    if (!obj(r)) throw new Error(`${where} must be {node, mode, days?, boost?}`);
    for (const k of Object.keys(r))
      if (!["node", "mode", "days", "boost"].includes(k))
        throw new Error(`${where}: unknown field ${k}`);
    if (typeof r.node !== "string" || !r.node) throw new Error(`${where}.node is required`);
    if (!(MODES as readonly unknown[]).includes(r.mode))
      throw new Error(`${where}.mode must be one of ${MODES.join(", ")}`);
    if (r.mode === "satisfied" && !int(r.days, 1, 365))
      throw new Error(`${where}.days (1 to 365) is required for satisfied`);
    if (r.mode !== "satisfied" && r.days !== undefined)
      throw new Error(`${where}.days applies to satisfied only`);
    if (r.boost !== undefined && (r.mode !== "boost" || !num(r.boost, 1, 20)))
      throw new Error(`${where}.boost (1 to 20) applies to boost only`);
  }
}

function checkAttributes(v: unknown): void {
  if (!Array.isArray(v) || v.length > 12)
    throw new Error("interestSettings: interestAttributes must be a list of at most 12 entries");
  for (const [i, a] of v.entries()) {
    const where = `interestSettings: interestAttributes[${i}]`;
    if (!obj(a)) throw new Error(`${where} must be {attribute, kind?, bands?, weight?}`);
    for (const k of Object.keys(a))
      if (!["attribute", "kind", "bands", "weight"].includes(k))
        throw new Error(`${where}: unknown field ${k}`);
    if (typeof a.attribute !== "string" || !/^[A-Za-z0-9_]+(\.[A-Za-z0-9_]+)*$/.test(a.attribute))
      throw new Error(`${where}.attribute must be an event attribute name or a dotted path`);
    if (
      a.kind !== undefined &&
      (typeof a.kind !== "string" || !/^[a-z][a-z0-9_]{0,31}$/.test(a.kind))
    )
      throw new Error(`${where}.kind must be lower-case letters, digits and _`);
    if (a.kind === "size") throw new Error(`${where}.kind size is not an interest kind`);
    if (a.weight !== undefined && !num(a.weight, 0, 20))
      throw new Error(`${where}.weight must be 0 to 20`);
    if (a.bands !== undefined) {
      const b = a.bands;
      if (
        !Array.isArray(b) ||
        b.length < 1 ||
        b.length > 10 ||
        b.some(
          (x, j) =>
            typeof x !== "number" || !Number.isFinite(x) || (j > 0 && x <= (b[j - 1] as number)),
        )
      )
        throw new Error(`${where}.bands must be 1 to 10 ascending numbers`);
    }
  }
}

const pick = (o: Record<string, unknown>) =>
  Object.fromEntries(FIELDS.filter((f) => o[f] !== undefined).map((f) => [f, o[f]]));

async function put(ctx: Ctx, d: Record<string, unknown>) {
  const cur = ((await ctx.call("GET", "interests/settings")) ?? {}) as Record<string, unknown>;
  const want = pick(d);
  const body: Record<string, unknown> = {};
  for (const f of FIELDS) {
    if ((MAPS as readonly string[]).includes(f)) {
      // merge-patch: a key the file does not name is removed with null
      const mine = (want[f] ?? {}) as Record<string, unknown>;
      const had = (cur[f] ?? {}) as Record<string, unknown>;
      body[f] = {
        ...Object.fromEntries(Object.keys(had).map((k) => [k, null])),
        ...mine,
      };
    } else body[f] = want[f] === undefined ? null : want[f];
  }
  await ctx.call("PUT", `interests/settings${ctx.org ? `?orgId=${ctx.org}` : ""}`, body);
}

export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  compare: FIELDS,
  check(raw) {
    if (raw.eventWeights !== undefined)
      checkMap("eventWeights", raw.eventWeights, (x) => num(x, 0, 20), "a number from 0 to 20");
    if (raw.halfLifeDays !== undefined)
      checkMap(
        "halfLifeDays",
        raw.halfLifeDays,
        (x) => int(x, 1, 3650),
        "a whole number of days (1 to 3650)",
      );
    if (raw.defaultEventWeight !== undefined && !num(raw.defaultEventWeight, 0, 20))
      throw new Error("interestSettings: defaultEventWeight must be 0 to 20");
    if (
      raw.defaultPrivateHalfLifeDays !== undefined &&
      !int(raw.defaultPrivateHalfLifeDays, 1, 3650)
    )
      throw new Error("interestSettings: defaultPrivateHalfLifeDays must be 1 to 3650 days");
    if (
      raw.purchaseEvents !== undefined &&
      (!Array.isArray(raw.purchaseEvents) ||
        raw.purchaseEvents.length < 1 ||
        raw.purchaseEvents.length > 20 ||
        raw.purchaseEvents.some((e) => typeof e !== "string"))
    )
      throw new Error("interestSettings: purchaseEvents must be 1 to 20 event names");
    if (raw.afterPurchase !== undefined) checkAfterPurchase(raw.afterPurchase);
    if (
      raw.defaultAfterPurchase !== undefined &&
      raw.defaultAfterPurchase !== "boost" &&
      raw.defaultAfterPurchase !== "neutral"
    )
      throw new Error("interestSettings: defaultAfterPurchase must be boost or neutral");
    if (raw.interestAttributes !== undefined) checkAttributes(raw.interestAttributes);
  },
  async list(ctx) {
    const j = (await ctx.call("GET", "interests/settings")) as Record<string, unknown> | null;
    return j ? [{ name: "default", ...DEFAULTS, ...pick(j) }] : [];
  },
  create: (ctx, d) => put(ctx, d),
  update: (ctx, d) => put(ctx, d),
  // the fields a file leaves out are at their defaults, so a partial file is still in sync
  view: (d) => ({ ...d, ...DEFAULTS, ...pick(d) }),
} satisfies Adapter;

/** JSON Schema of the `interestSettings` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "How the org's interests are built (PF-33, PF-34, PF-37), one per org: PUT /interests/settings. A field left out has its default.",
  properties: {
    eventWeights: {
      type: "object",
      description:
        "How much one event of a name adds to the interests it touches, 0 to 20 (0 builds none). A name not listed counts defaultEventWeight.",
      additionalProperties: { type: "number", minimum: 0, maximum: 20 },
    },
    defaultEventWeight: { type: "number", minimum: 0, maximum: 20, description: "Default 1." },
    halfLifeDays: {
      type: "object",
      description:
        "Days a private interest of this kind (`brand`, `category`, `era`, ...) takes to lose half its score.",
      additionalProperties: { type: "integer", minimum: 1, maximum: 3650 },
    },
    defaultPrivateHalfLifeDays: {
      type: "integer",
      minimum: 1,
      maximum: 3650,
      description: "Half-life of a private kind halfLifeDays does not name (default 90).",
    },
    purchaseEvents: {
      type: "array",
      minItems: 1,
      maxItems: 20,
      items: { type: "string" },
      description: "Event names that are a purchase (default [purchase]).",
    },
    afterPurchase: {
      type: "array",
      maxItems: 200,
      description:
        "What a purchase does to an interest: boost (times `boost`), neutral (no signal) or satisfied (the interest is left out for `days`).",
      items: {
        type: "object",
        required: ["node", "mode"],
        properties: {
          node: { type: "string", description: "A network node id or `private/<kind>/<value>`." },
          mode: { enum: [...MODES] },
          days: { type: "integer", minimum: 1, maximum: 365 },
          boost: { type: "number", minimum: 1, maximum: 20 },
        },
        additionalProperties: false,
      },
    },
    defaultAfterPurchase: { enum: ["boost", "neutral"], description: "Default boost." },
    interestAttributes: {
      type: "array",
      maxItems: 12,
      description:
        "The event attributes that become private interests (default category and brand). A property can set its own.",
      items: {
        type: "object",
        required: ["attribute"],
        properties: {
          attribute: { type: "string" },
          kind: { type: "string", pattern: "^[a-z][a-z0-9_]{0,31}$" },
          bands: { type: "array", minItems: 1, maxItems: 10, items: { type: "number" } },
          weight: { type: "number", minimum: 0, maximum: 20 },
        },
        additionalProperties: false,
      },
    },
  },
  additionalProperties: false,
};
