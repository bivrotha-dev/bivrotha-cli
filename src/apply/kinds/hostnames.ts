import { optPid } from "./_item.ts";
import { type Adapter, type Ctx, enc, type Item } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 285;

const body = (ctx: Ctx, d: Item) => {
  const propertyId = optPid(ctx, d);
  return {
    hostname: d.name,
    ...(propertyId ? { propertyId } : {}),
    ...(d.region ? { region: d.region } : {}),
    ...(d.purpose ? { purpose: d.purpose } : {}),
  };
};
const add = async (ctx: Ctx, d: Item) => void (await ctx.call("POST", "hostnames", body(ctx, d)));
const drop = async (ctx: Ctx, l: Item) =>
  void (await ctx.call("DELETE", `hostnames/${enc(String(l.hostname ?? l.name))}`));

// EDGE-10: custom hostnames, identified by the hostname. The API has no change: a different property,
// region or purpose is a DELETE and a POST (the certificate is issued again). Verification and
// certificate status are the provider's, never compared.
export const kind = {
  key: (i) => String(i.hostname ?? i.name).toLowerCase(),
  label: (r) => String(r.hostname),
  metaKind: "custom-hostnames",
  metaId: (l) => String(l.hostname ?? l.name),
  compare: ["propertyId", "region", "purpose"],
  async list(ctx) {
    const j = (await ctx.call("GET", "hostnames")) as {
      hostnames?: Record<string, unknown>[];
    } | null;
    return (j?.hostnames ?? []).map((r) => ({ ...r, name: String(r.hostname) }));
  },
  create: add,
  update: async (ctx, d, l) => {
    await drop(ctx, l);
    await add(ctx, d);
  },
  remove: drop,
} satisfies Adapter;

/** JSON Schema of the `hostnames` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Custom hostnames (EDGE-10), identified by the hostname: your own subdomain pointed at the edge. Any change of property, region or purpose removes the hostname and registers it again, which issues a new certificate; point the CNAME again if the target changed. Verification and certificate status come from the provider and are not compared.",
  items: {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: { type: "string", description: "The hostname, e.g. data.example.com." },
      hostname: { type: "string", description: "The hostname; same as name." },
      property: { $ref: "#/$defs/propertyRef" },
      propertyId: { type: "string", format: "uuid" },
      region: { type: "string", pattern: "^[a-z]{2,8}$", description: "Edge region (default us)." },
      purpose: { enum: ["collection", "preference_centre"] },
    },
  },
};
