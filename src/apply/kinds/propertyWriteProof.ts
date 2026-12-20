import { type Adapter, byProperty, type Ctx, enc, type Item, pid, propIds } from "./_lib.ts";

/** Position in the apply order (after properties, which it references). A new kind picks a free number. */
export const order = 12;

const MODES = ["origin", "monitor", "visitor_token"];

/** What a property that lists nothing has: the origin rule, no pixel without an origin. */
const settings = (d: Record<string, unknown>) => ({
  writeProof: String(d.writeProof ?? "origin"),
  pixelWithoutOrigin: d.pixelWithoutOrigin === true,
});

const patch = async (ctx: Ctx, d: Item, s: ReturnType<typeof settings>): Promise<void> => {
  await ctx.call("PATCH", `properties/${enc(pid(ctx, d))}`, { orgId: ctx.org, ...s });
};

export const kind = {
  key: byProperty,
  label: (r) => String(r.property ?? r.propertyId),
  property: true,
  compare: ["writeProof", "pixelWithoutOrigin"],
  view: (d) => ({ ...d, ...settings(d) }),
  async list(ctx, desired) {
    const out: Item[] = [];
    for (const p of propIds(ctx, desired)) {
      const doc = (await ctx.call("GET", `properties/${enc(p)}`)) as Item | null;
      const s = settings(doc ?? {});
      // a property at the defaults has nothing to manage; it is listed only once something is set
      if (s.writeProof !== "origin" || s.pixelWithoutOrigin)
        out.push({ name: p, propertyId: p, ...s });
    }
    return out;
  },
  create: (ctx, d) => patch(ctx, d, settings(d)),
  update: (ctx, d) => patch(ctx, d, settings(d)),
  remove: (ctx, live) => patch(ctx, live, settings({})),
} satisfies Adapter;

/** JSON Schema of the `propertyWriteProof` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "What a property's public-key writes must prove (EV-23) and whether the image pixel accepts a request with no origin (EV-109). A property that is not listed, or that is removed from the list, goes back to origin and false. visitor_token needs visitor tokens enabled on the edge.",
  items: {
    type: "object",
    anyOf: [
      {
        required: ["property"],
      },
      {
        required: ["propertyId"],
      },
    ],
    additionalProperties: false,
    properties: {
      property: {
        $ref: "#/$defs/propertyRef",
      },
      propertyId: {
        type: "string",
        format: "uuid",
      },
      writeProof: {
        enum: MODES,
        default: "origin",
        description:
          "origin: the Origin must be an allowed domain. monitor: as origin, and writes that would fail under visitor_token are accepted with a warning and counted. visitor_token: every public-key write needs a valid X-Bivrotha-Visitor token for the event's anonymous id.",
      },
      pixelWithoutOrigin: {
        type: "boolean",
        default: false,
        description: "Accept GET /v1/pixel with neither Origin nor Referer (an <img> in an email).",
      },
    },
  },
};
