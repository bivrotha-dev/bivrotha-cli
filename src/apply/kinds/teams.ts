import { type Adapter, enc, type Item, rowsOf } from "./_lib.ts";

/** Position in the apply order (after users, 260: teams hold people who must be members first). */
export const order = 262;

type Grant = { role: string; propertyId?: string; environment?: string };

const gkey = (g: Grant) => `${g.role}|${g.propertyId ?? ""}|${g.environment ?? ""}`;
const canonGrants = (gs: unknown): Grant[] =>
  ((Array.isArray(gs) ? gs : []) as Record<string, unknown>[])
    .map((g) => ({
      role: String(g.role),
      ...(g.propertyId ? { propertyId: String(g.propertyId) } : {}),
      ...(g.environment ? { environment: String(g.environment) } : {}),
    }))
    .sort((a, b) => gkey(a).localeCompare(gkey(b)));
const canonEmails = (ms: unknown): string[] =>
  ((Array.isArray(ms) ? ms : []) as unknown[]).map((m) => String(m).trim().toLowerCase()).sort();

const path = (id: unknown) => `teams/${enc(String(id))}`;

/** user id by lower-cased email, for the people the file names. */
async function userIds(ctx: Parameters<Adapter["create"]>[0], emails: string[]) {
  const rows = rowsOf(await ctx.call("GET", "users"));
  const byEmail = new Map(rows.map((r) => [String(r.email).toLowerCase(), String(r.userId)]));
  return emails.map((e) => {
    const id = byEmail.get(e);
    if (!id) throw new Error(`team member "${e}" is not a member of the organization`);
    return [e, id] as const;
  });
}

/** Brings members and grants of team `id` to the file's, touching only the lists the file names. */
async function converge(ctx: Parameters<Adapter["create"]>[0], id: unknown, d: Item, live?: Item) {
  const scim = live?.source === "scim"; // the IdP owns the people of its teams
  if (d.members !== undefined && !scim) {
    const want = canonEmails(d.members);
    const have = new Set(canonEmails(live?.members));
    const ids = await userIds(
      ctx,
      want.filter((e) => !have.has(e)),
    );
    for (const [, userId] of ids)
      await ctx.call("POST", `${path(id)}/members`, { orgId: ctx.org, userId });
    const drop = [...have].filter((e) => !want.includes(e));
    if (drop.length)
      for (const [, userId] of await userIds(ctx, drop))
        await ctx.call("DELETE", `${path(id)}/members/${enc(userId)}`);
  }
  if (d.grants !== undefined) {
    const want = canonGrants(d.grants);
    const have = rowsOf(live ? await ctx.call("GET", `${path(id)}/grants`) : []);
    const wantKeys = new Set(want.map(gkey));
    const haveKeys = new Set(have.map((g) => gkey(canonGrants([g])[0] as Grant)));
    // remove first: a changed scope is a remove and an add
    for (const g of have)
      if (!wantKeys.has(gkey(canonGrants([g])[0] as Grant)) && g.source !== "scim")
        await ctx.call("DELETE", `${path(id)}/grants/${enc(String(g.id))}`);
    for (const g of want)
      if (!haveKeys.has(gkey(g)))
        await ctx.call("POST", `${path(id)}/grants`, { orgId: ctx.org, ...g });
  }
}

export const kind = {
  key: (i) => i.name.toLowerCase(),
  check(raw) {
    for (const g of (Array.isArray(raw.grants) ? raw.grants : []) as Record<string, unknown>[])
      if (g.role === "owner")
        throw new Error(`team "${String(raw.name)}": a team never grants owner`);
  },
  compare: ["description", "members", "grants"],
  view: (d) => ({
    ...d,
    ...(d.members !== undefined ? { members: canonEmails(d.members) } : {}),
    ...(d.grants !== undefined ? { grants: canonGrants(d.grants) } : {}),
  }),
  async list(ctx) {
    const out: Item[] = [];
    for (const t of rowsOf(await ctx.call("GET", "teams"))) {
      const full = (await ctx.call("GET", path(t.id))) as Record<string, unknown>;
      const members = (full.members ?? []) as { email: string }[];
      out.push({
        ...full,
        name: String(full.name),
        members: canonEmails(members.map((m) => m.email)),
        // a grant a SCIM group gets from its name is not the file's to manage
        grants: canonGrants(
          ((full.grants ?? []) as Record<string, unknown>[]).filter((g) => g.source !== "scim"),
        ),
      });
    }
    return out;
  },
  async create(ctx, d) {
    const made = (await ctx.call("POST", "teams", {
      orgId: ctx.org,
      name: d.name,
      ...(d.description !== undefined ? { description: d.description } : {}),
    })) as { id: string };
    await converge(ctx, made.id, d);
  },
  async update(ctx, d, live) {
    if (d.description !== undefined && d.description !== live.description)
      await ctx.call("PATCH", path(live.id), { orgId: ctx.org, description: d.description });
    await converge(ctx, live.id, d, live);
  },
  // DELETE answers 409 team_in_use while a resource names the team as owner-team
  remove: async (ctx, live) => void (await ctx.call("DELETE", path(live.id))),
} satisfies Adapter;

/** JSON Schema of the `teams` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Teams (OP-27): people and the roles they hold together. Identity is the name. `members` are the emails of people who already belong to the org; `grants` are roles (never owner), each optionally limited to one property and environment. A list left out is not managed; a list given is exact. Sensitive (CFG-8).",
  items: {
    type: "object",
    required: ["name"],
    additionalProperties: false,
    properties: {
      name: { type: "string", minLength: 1, maxLength: 120 },
      description: { type: "string", maxLength: 2000 },
      members: { type: "array", items: { type: "string", format: "email" } },
      grants: {
        type: "array",
        items: {
          type: "object",
          required: ["role"],
          additionalProperties: false,
          properties: {
            role: {
              type: "string",
              description:
                "admin, analyst, developer, approver, viewer, billing or custom:<name>; never owner.",
            },
            propertyId: { type: "string", format: "uuid" },
            environment: { enum: ["dev", "staging", "prod"] },
          },
        },
      },
    },
  },
};
