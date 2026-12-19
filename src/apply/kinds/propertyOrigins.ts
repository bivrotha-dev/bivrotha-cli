import { type Adapter, byProperty, type Ctx, enc, type Item, pid, propIds } from "./_lib.ts";

/** Position in the apply order (after properties, which it references). A new kind picks a free number. */
export const order = 11;

const sorted = (v: unknown) => [...new Set(((v as string[] | undefined) ?? []).map(String))].sort();

const url = (ctx: Ctx, d: Item) => `properties/${enc(pid(ctx, d))}/origins`;

/** PUT with the adds and removes; a prod property needs the environment confirmed, like flags. */
async function change(ctx: Ctx, d: Item, add: string[], remove: string[]) {
  if (!add.length && !remove.length) return;
  const h = ctx.confirmEnv ? { "x-confirm-environment": ctx.confirmEnv } : undefined;
  await ctx.call(
    "PUT",
    url(ctx, d),
    { orgId: ctx.org, ...(add.length ? { add } : {}), ...(remove.length ? { remove } : {}) },
    h,
  );
}

export const kind = {
  key: byProperty,
  label: (r) => String(r.property ?? r.propertyId),
  property: true,
  compare: ["origins"],
  view: (d) => ({ ...d, origins: sorted(d.origins) }),
  async list(ctx, desired) {
    const out: Item[] = [];
    for (const p of propIds(ctx, desired)) {
      const doc = (await ctx.call("GET", `properties/${enc(p)}/origins`)) as {
        origins?: { origin: string }[];
      } | null;
      const origins = sorted((doc?.origins ?? []).map((o) => o.origin));
      if (origins.length) out.push({ name: p, propertyId: p, origins });
    }
    return out;
  },
  create: (ctx, d) => change(ctx, d, sorted(d.origins), []),
  update: (ctx, d, live) => {
    const want = sorted(d.origins);
    const have = sorted(live.origins);
    return change(
      ctx,
      d,
      want.filter((o) => !have.includes(o)),
      have.filter((o) => !want.includes(o)),
    );
  },
  remove: (ctx, live) => change(ctx, live, [], sorted(live.origins)),
} satisfies Adapter;

/** JSON Schema of the `propertyOrigins` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Origins besides websites that may use a property's public key (F-P31): browser extensions, desktop webviews, the literal native (apps send no Origin) and null (dev properties only). The list is the whole set: origins not listed are removed. Prod properties need --confirm-env prod.",
  items: {
    type: "object",
    required: ["origins"],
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
      origins: {
        type: "array",
        maxItems: 50,
        items: {
          type: "string",
          minLength: 1,
          maxLength: 255,
          description:
            "scheme://host[:port] with a non-web scheme (chrome-extension://abc, tauri://localhost), native, or null. A website needs domain verification instead.",
        },
      },
    },
  },
};
