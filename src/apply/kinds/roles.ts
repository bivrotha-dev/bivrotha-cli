import { allRows } from "./_item.ts";
import { type Adapter, byName, type Ctx, enc, type Item } from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 258;

const PREFIX = "custom:";
const bare = (n: string) => (n.startsWith(PREFIX) ? n.slice(PREFIX.length) : n);

// A custom role, identified by its name (members and service accounts hold it as `custom:<name>`).
// POST /roles creates or replaces, so create and update are one call.
const save = async (ctx: Ctx, d: Item) =>
  void (await ctx.call("POST", "roles", {
    orgId: ctx.org,
    name: d.name,
    ...(d.description === undefined ? {} : { description: d.description }),
    permissions: d.permissions,
  }));

export const kind = {
  key: byName,
  compare: ["description", "permissions"],
  async list(ctx) {
    return (await allRows(ctx, "roles", "roles"))
      .filter((r) => r.builtIn !== true)
      .map((r) => ({
        ...r,
        name: bare(String(r.name)),
        permissions: [...((r.permissions ?? []) as string[])].sort(),
      }));
  },
  view: (d) => ({ ...d, permissions: [...((d.permissions ?? []) as string[])].sort() }),
  create: save,
  update: save,
  remove: async (ctx, l) => void (await ctx.call("DELETE", `roles/${enc(l.name)}`)),
} satisfies Adapter;

/** JSON Schema of the `roles` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Custom roles, identified by name (members hold one as `custom:<name>`). POST /roles replaces the role, so a permission the file leaves out is removed. A role that members still hold cannot be removed (409 role_in_use). Sensitive (CFG-8).",
  items: {
    type: "object",
    required: ["name", "permissions"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        pattern: "^[a-z0-9][a-z0-9_-]{0,47}$",
        description: "Lowercase letters, digits, - and _ (max 48).",
      },
      description: { type: "string", maxLength: 500 },
      permissions: {
        type: "array",
        minItems: 1,
        maxItems: 32,
        items: { type: "string", minLength: 1 },
        description: "Permission names such as data.read; GET /roles lists them.",
      },
    },
  },
};
