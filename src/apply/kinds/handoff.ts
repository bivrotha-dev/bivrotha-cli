import { type Adapter, byProperty, handoffPut, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 280;

export const kind = {
  key: byProperty,
  label: (r) => String(r.property ?? r.propertyId),
  property: true,
  compare: ["enabled", "scope"],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "handoff")).map((r) => ({
      ...r,
      name: String(r.propertyId),
    }));
  },
  create: (ctx, d) => handoffPut(ctx, d),
  update: (ctx, d) => handoffPut(ctx, d),
  remove: (ctx, l) => handoffPut(ctx, l, false),
} satisfies Adapter;

/** JSON Schema of the `handoff` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Network-ID handoff per property (the sharing switch and its reach). Sensitive (CFG-8).",
  items: {
    type: "object",
    required: ["enabled"],
    anyOf: [
      {
        required: ["property"],
      },
      {
        required: ["propertyId"],
      },
    ],
    properties: {
      property: {
        $ref: "#/$defs/propertyRef",
      },
      propertyId: {
        type: "string",
      },
      enabled: {
        type: "boolean",
      },
      scope: {
        enum: ["org", "network"],
        description:
          "org (default): tokens reach other properties of this org only. network: also another org's property that has scope network, both in sharing mode network or collab; such a token carries the Network ID only.",
      },
    },
  },
};
