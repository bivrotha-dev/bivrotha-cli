import { allRows } from "./_item.ts";
import { type Adapter, type Ctx, enc, type Item } from "./_lib.ts";

/** Position in the apply order: after the touch types a code names (216). */
export const order = 217;

const FIELDS = ["touchType", "touchId", "campaign", "expiresAt"];
const PATH = "analytics/attribution/codes";

/** A code as the API stores it: trimmed and lower-cased. */
const norm = (c: unknown) => String(c).trim().toLowerCase();

/** An item with the API's defaults filled in, so a YAML entry that leaves a field out compares equal. */
const full = (d: Record<string, unknown>): Item => ({
  name: norm(d.name),
  touchType: d.touchType,
  touchId: d.touchId,
  campaign: d.campaign ?? "",
  expiresAt: d.expiresAt ? new Date(String(d.expiresAt)).toISOString() : null,
});

const put = async (ctx: Ctx, d: Item) =>
  void (await ctx.call("PUT", PATH, {
    code: d.name,
    touchType: d.touchType,
    touchId: d.touchId,
    campaign: d.campaign ?? "",
    expiresAt: d.expiresAt ?? null,
  }));

// MK-59: coupon and promotion codes that are touches of their own. Identified by the code (case ignored).
export const kind = {
  after: ["attributionTouchTypes"],
  key: (i) => norm(i.name),
  compare: FIELDS,
  async list(ctx) {
    return (await allRows(ctx, `${PATH}?limit=1000`, "codes")).map((r) =>
      full({ ...r, name: r.code }),
    );
  },
  view: (d) => full(d),
  create: put,
  update: put,
  remove: async (ctx, l) => void (await ctx.call("DELETE", `${PATH}?code=${enc(String(l.name))}`)),
} satisfies Adapter;

/** JSON Schema of the `attributionCodes` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Coupon and promotion codes that are touches of their own (MK-59): an event that carries the code in coupon or coupons records the touch of its type and id, with no click. Identified by the code (`name`, case ignored). Needs the touch type declared in attributionTouchTypes.",
  items: {
    type: "object",
    required: ["name", "touchType", "touchId"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 128, description: "The code." },
      touchType: { type: "string", pattern: "^[a-z][a-z0-9_]{0,31}$" },
      touchId: { type: "string", minLength: 1, maxLength: 256 },
      campaign: { type: "string", maxLength: 256 },
      expiresAt: { type: ["string", "null"], format: "date-time" },
    },
  },
} as const;
