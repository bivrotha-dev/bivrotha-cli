import { type Adapter, byName, enc, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 216;

const FIELDS = [
  "urlParam",
  "attribute",
  "eventName",
  "idAttr",
  "campaignAttr",
  "lookbackDays",
  "weight",
  "exposure",
  "profileTrait",
];
const DEFAULTS: Record<string, unknown> = {
  idAttr: "id",
  campaignAttr: "campaign",
  lookbackDays: 30,
  weight: 1,
  exposure: false,
  profileTrait: true,
  urlParam: null,
  attribute: null,
  eventName: null,
};

/** A type with the API's defaults filled in, so a YAML entry that leaves a field out compares equal. */
// MK-60: an exposure type (fed by its event) defaults to a 1-day window, a quarter of a click and no profile trait.
const EXPOSURE_DEFAULTS: Record<string, unknown> = {
  lookbackDays: 1,
  weight: 0.25,
  profileTrait: false,
};

const full = (d: Record<string, unknown>) => ({
  ...Object.fromEntries(
    FIELDS.map((k) => [
      k,
      d[k] ?? (d.exposure === true ? EXPOSURE_DEFAULTS[k] : undefined) ?? DEFAULTS[k],
    ]),
  ),
  name: String(d.name),
});

// MK-53: the touch types attribution credits besides UTM, click-id and referrer touches.
export const kind = {
  key: byName,
  compare: FIELDS,
  async list(ctx) {
    const doc = (await ctx.call("GET", "analytics/attribution/touch-types")) as {
      touchTypes?: Record<string, unknown>[];
    } | null;
    return rowsOf(doc?.touchTypes ?? []).map(full);
  },
  view: (d) => full(d),
  create: async (ctx, d) => void (await ctx.call("PUT", "analytics/attribution/touch-types", d)),
  update: async (ctx, d) => void (await ctx.call("PUT", "analytics/attribution/touch-types", d)),
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `analytics/attribution/touch-types?name=${enc(l.name)}`)),
} satisfies Adapter;

/** JSON Schema of the `attributionTouchTypes` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Touch types attribution credits besides UTM, click-id and referrer touches (MK-53): a partner, a referral or affiliate code, a creator link. The id of a touch is read from a URL parameter, an event attribute or a named event; a `touch` event feeds any type.",
  items: {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        pattern: "^[a-z][a-z0-9_]{0,31}$",
        not: { enum: ["marketing", "exposure"] },
      },
      urlParam: { type: ["string", "null"], pattern: "^[A-Za-z0-9_.-]{1,40}$" },
      attribute: { type: ["string", "null"], maxLength: 120 },
      eventName: { type: ["string", "null"], minLength: 1, maxLength: 120 },
      idAttr: { type: "string", maxLength: 120, default: "id" },
      campaignAttr: { type: "string", maxLength: 120, default: "campaign" },
      lookbackDays: { type: "integer", minimum: 1, maximum: 365, default: 30 },
      weight: { type: "number", exclusiveMinimum: 0, maximum: 1, default: 1 },
      exposure: { type: "boolean", default: false },
      profileTrait: { type: "boolean", default: true },
    },
  },
} as const;
