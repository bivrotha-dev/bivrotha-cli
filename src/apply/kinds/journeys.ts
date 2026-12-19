import { type Adapter, byName, enc, journeyWrite, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 90;

export const kind = {
  key: byName,
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "journeys")).map((r) => ({
      id: r.id,
      name: String(r.name),
      status: r.status,
      definition: r.definition,
    }));
  },
  async create(ctx, d) {
    const r = (await ctx.call("POST", "journeys", { orgId: ctx.org, name: d.name })) as {
      id?: string;
    } | null;
    if (r?.id) await journeyWrite(ctx, r.id, d);
  },
  update: (ctx, d, l) => journeyWrite(ctx, String(l.id), d, l),
  // No delete route: prune pauses instead of removing history.
  remove: async (ctx, l) =>
    void (await ctx.call("POST", `journeys/${enc(String(l.id))}`, {
      orgId: ctx.org,
      status: "paused",
    })),
} satisfies Adapter;

/** JSON Schema of the `journeys` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  items: {
    type: "object",
    required: ["name"],
    properties: {
      name: {
        $ref: "#/$defs/name",
      },
      status: {
        enum: ["draft", "live", "paused"],
      },
      definition: {
        $ref: "#/$defs/json",
        description: "A changed definition publishes the next immutable version.",
      },
    },
  },
};
