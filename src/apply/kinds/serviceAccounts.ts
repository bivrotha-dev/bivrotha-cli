import { optPid } from "./_item.ts";
import { type Adapter, byName, type Ctx, enc, type Item, rowsOf } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 262;

const body = (ctx: Ctx, d: Item) => {
  const propertyId = optPid(ctx, d);
  return {
    orgId: ctx.org,
    role: d.role,
    ...(propertyId ? { propertyId } : {}),
    ...(d.environment ? { environment: d.environment } : {}),
  };
};

// CS-68, API-15: service accounts (CI, agents, integrations), identified by name. The file manages the
// account and its grant, never a token: apply mints none (no `tokenDays`), so no secret is ever created
// here; tokens are issued with `bivrotha service-accounts tokens create`.
export const kind = {
  key: byName,
  // a custom role and a property named by the account exist first
  after: ["roles", "properties"],
  compare: ["role", "propertyId", "environment"],
  async list(ctx) {
    return rowsOf(await ctx.call("GET", "service-accounts")).map((r) => ({
      ...r,
      name: String(r.name),
    }));
  },
  create: async (ctx, d) =>
    void (await ctx.call("POST", "service-accounts", { ...body(ctx, d), name: d.name })),
  // PATCH changes the grant in place, so a role change keeps the account and its tokens
  update: async (ctx, d, l) =>
    void (await ctx.call("PATCH", `service-accounts/${enc(String(l.id))}`, body(ctx, d))),
  remove: async (ctx, l) =>
    void (await ctx.call("DELETE", `service-accounts/${enc(String(l.id))}`)),
} satisfies Adapter;

/** JSON Schema of the `serviceAccounts` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Service accounts, identified by name: the account and its grant (role, property, environment). Apply issues no token, so no secret passes through the file; a role change updates the account in place and keeps its tokens. Removing one deletes its tokens. Sensitive (CFG-8).",
  items: {
    type: "object",
    required: ["name", "role"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 120 },
      role: {
        type: "string",
        description: "A built-in role other than owner, or custom:<name> (see `roles`).",
      },
      property: { $ref: "#/$defs/propertyRef" },
      propertyId: { type: "string", format: "uuid" },
      environment: {
        type: "string",
        description: "Limits the grant to the properties of one environment (dev, staging, prod).",
      },
    },
  },
};
