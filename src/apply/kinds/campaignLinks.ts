import { allRows } from "./_item.ts";
import { type Adapter, type Ctx, enc, type Item } from "./_lib.ts";

/** Position in the apply order: after the touch types a link names (216). */
export const order = 218;

const FIELDS = ["touchType", "touchId", "campaign", "meta", "destinationUrl", "expiresAt"];
const PATH = "links";

const iso = (v: unknown) => (v ? new Date(String(v)).toISOString() : null);

/** A link with the API's defaults filled in, so a YAML entry that leaves a field out compares equal. */
const full = (d: Record<string, unknown>): Item => ({
  name: String(d.name),
  touchType: d.touchType,
  touchId: d.touchId,
  campaign: d.campaign ?? "",
  meta: d.meta ?? {},
  destinationUrl: d.destinationUrl ?? null,
  expiresAt: iso(d.expiresAt),
});

const create = async (ctx: Ctx, d: Item) =>
  void (await ctx.call("POST", PATH, {
    ref: d.name,
    touchType: d.touchType,
    touchId: d.touchId,
    ...(d.campaign ? { campaign: d.campaign } : {}),
    ...(d.meta ? { meta: d.meta } : {}),
    ...(d.destinationUrl ? { destinationUrl: d.destinationUrl } : {}),
    ...(d.expiresAt ? { expiresAt: d.expiresAt } : {}),
    ...(d.propertyId ? { propertyId: d.propertyId } : {}),
  }));

// MK-57: campaign links; the name is the ref. A link's type, id, destination and ref never change
// (`PATCH` takes campaign, meta and expiry): a change of those is a new ref. Removing one archives
// it, and its ref is never reused, so it cannot be created again.
export const kind = {
  after: ["attributionTouchTypes"],
  key: (i) => String(i.name),
  compare: FIELDS,
  async list(ctx) {
    return (await allRows(ctx, `${PATH}?limit=1000`, "links")).map((r) =>
      full({ ...r, name: r.ref }),
    );
  },
  view: (d) => full(d),
  create,
  update: async (ctx, d, live) => {
    for (const f of ["touchType", "touchId", "destinationUrl"])
      if ((d[f] ?? null) !== (live[f] ?? null))
        throw new Error(
          `link ${String(d.name)}: ${f} cannot change; give the new link another name (ref)`,
        );
    void (await ctx.call("PATCH", `${PATH}/${enc(String(d.name))}`, {
      campaign: d.campaign ?? "",
      meta: d.meta ?? {},
      expiresAt: iso(d.expiresAt),
    }));
  },
  remove: async (ctx, l) => void (await ctx.call("DELETE", `${PATH}/${enc(String(l.name))}`)),
} satisfies Adapter;

/** JSON Schema of the `campaignLinks` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Campaign links (MK-57): a ref that names a declared touch type and an id; any event whose page URL carries ?bv_ref=<ref> records that touch. Identified by the ref (`name`, 6-64 characters of A-Z a-z 0-9 _ . ~ -). The type, id and destination of a link do not change; a link removed from the file is archived and its ref is never reused. A ref names a campaign, a partner or a placement, never a person.",
  items: {
    type: "object",
    required: ["name", "touchType", "touchId"],
    additionalProperties: false,
    properties: {
      name: { type: "string", pattern: "^[A-Za-z0-9_.~-]{6,64}$", description: "The ref." },
      touchType: { type: "string", pattern: "^[a-z][a-z0-9_]{0,31}$" },
      touchId: { type: "string", minLength: 1, maxLength: 256 },
      campaign: { type: "string", maxLength: 256 },
      meta: {
        type: "object",
        maxProperties: 20,
        additionalProperties: { type: "string", maxLength: 256 },
      },
      propertyId: { type: "string", format: "uuid" },
      destinationUrl: { type: ["string", "null"], format: "uri", maxLength: 2048 },
      expiresAt: { type: ["string", "null"], format: "date-time" },
    },
  },
} as const;
