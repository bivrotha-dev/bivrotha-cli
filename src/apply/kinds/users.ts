import { type Adapter, enc, rowsOf, userBody } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 260;

export const kind = {
  key: (i) => `${String(i.email ?? i.name)}@${String(i.propertyId ?? i.property ?? "*")}`,
  label: (r) => String(r.email),
  // Only the grant itself is stored.
  compare: ["role", "environment"],
  async list(ctx) {
    // a service account's own member row belongs to the `serviceAccounts` kind; the rest of a row (last
    // activity, mfa, teams) is the server's, not the grant
    return rowsOf(await ctx.call("GET", "users"))
      .filter((r) => !String(r.email).endsWith("@service.bivrotha.invalid"))
      .map((r) => ({
        name: String(r.email),
        email: r.email,
        role: r.role,
        ...(r.propertyId ? { propertyId: r.propertyId } : {}),
        ...(r.environment ? { environment: r.environment } : {}),
      }));
  },
  create: async (ctx, d) => void (await ctx.call("POST", "users", userBody(ctx, d))),
  // PATCH /users/{userId} changes the role or scope of the existing grant.
  async update(ctx, d, l) {
    const { email: _e, role: _r, ...scope } = userBody(ctx, d);
    await ctx.call("PATCH", `users/${enc(String(l.userId))}`, {
      ...scope,
      role: d.role,
      environment: d.environment ?? null,
    });
  },
  // DELETE removes the member from the org (every property scope); the last owner is refused.
  remove: async (ctx, l) => void (await ctx.call("DELETE", `users/${enc(String(l.userId))}`)),
} satisfies Adapter;

/** JSON Schema of the `users` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description: "Members and their role grants; identity is email plus property. Sensitive (CFG-8).",
  items: {
    type: "object",
    required: ["email", "role"],
    properties: {
      email: {
        type: "string",
        format: "email",
      },
      role: {
        enum: ["owner", "admin", "analyst", "developer", "approver", "viewer", "billing"],
      },
      property: {
        $ref: "#/$defs/propertyRef",
      },
      propertyId: {
        type: "string",
      },
      environment: {
        enum: ["dev", "staging", "prod"],
      },
    },
  },
};
