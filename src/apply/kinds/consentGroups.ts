import { type Adapter, byName, enc, type Item } from "./_lib.ts";

/** Position in the apply order: before `consent` (220), whose rows may name these groups. */
export const order = 219;

/** Members upper-case, without repeats, sorted: the form the list answers in, so YAML and live compare equal. */
const membersOf = (v: unknown): string[] =>
  [
    ...new Set(
      (Array.isArray(v) ? (v as unknown[]) : []).map((m) => String(m).trim().toUpperCase()),
    ),
  ].sort();

const orgOf = (ctx: { org?: string | undefined }) => {
  if (!ctx.org) throw new Error("consentGroups needs an org: pass --org or set BIVROTHA_ORG");
  return ctx.org;
};

const put = async (ctx: Parameters<Adapter["create"]>[0], d: Item) =>
  void (await ctx.call("PUT", `consent/region-groups/${enc(d.name)}`, {
    orgId: orgOf(ctx),
    members: membersOf(d.members),
    ...(d.description ? { description: d.description } : {}),
  }));

// CS-8: an org's own region groups, named by the region policy rows of `consent`. The built-in
// groups (EU, EEA, UK, US_OPT_OUT_STATES) are not managed here.
export const kind = {
  key: byName,
  compare: ["members", "description"],
  pending: "consent region groups API (CS-8)",
  async list(ctx) {
    const j = (await ctx.call("GET", `consent/region-groups?orgId=${enc(orgOf(ctx))}`)) as {
      custom?: Record<string, unknown>[];
    } | null;
    return (j?.custom ?? []).map((g) => ({
      name: String(g.name),
      members: membersOf(g.members),
      description: String(g.description ?? ""),
    }));
  },
  create: put,
  update: put,
  // refused with 409 group_in_use while a consent row still names the group
  remove: async (ctx, live) =>
    void (await ctx.call(
      "DELETE",
      `consent/region-groups/${enc(live.name)}?orgId=${enc(orgOf(ctx))}`,
    )),
  view: (d) => ({ ...d, members: membersOf(d.members), description: String(d.description ?? "") }),
} satisfies Adapter;

/** JSON Schema of the `consentGroups` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "The org's own region groups (CS-8): PUT /consent/region-groups/{name}. A `consent` region row may name the group. Applied before `consent`. The built-in groups EU, EEA, UK and US_OPT_OUT_STATES are not listed here. Sensitive (CFG-8).",
  items: {
    type: "object",
    required: ["name", "members"],
    additionalProperties: false,
    properties: {
      name: {
        type: "string",
        pattern: "^[A-Z][A-Z0-9_]{3,31}$",
        description:
          "4 to 32 characters: A-Z, 0-9 and _, starting with a letter. Not a built-in group name.",
      },
      members: {
        type: "array",
        minItems: 1,
        maxItems: 300,
        uniqueItems: true,
        items: {
          type: "string",
          pattern: "^([A-Z]{2}(-[A-Z0-9]{1,3})?|EU|EEA|UK|US_OPT_OUT_STATES)$",
          description:
            "A country (DE), a subdivision (CA-QC) or a built-in group (EEA). Groups do not nest.",
        },
      },
      description: { type: "string", maxLength: 200 },
    },
  },
} as const;
