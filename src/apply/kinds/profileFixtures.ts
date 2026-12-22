import { type Adapter, type Ctx, enc, type Item, pid, propIds } from "./_lib.ts";

/** Position in the apply order: after properties (others reference them), next to the profile kinds. */
export const order = 258;

const subjectOf = (i: Record<string, unknown>) => String(i.subject ?? i.name);
const scopeKey = (i: Item) => `${String(i.propertyId ?? i.property)}/${subjectOf(i)}`;

interface Page {
  fixtures?: { subject: string; profile?: unknown }[];
  nextCursor?: string | null;
}

const put = async (ctx: Ctx, d: Item) =>
  void (await ctx.call("PUT", `profiles/fixtures?property=${enc(pid(ctx, d))}`, {
    subject: subjectOf(d),
    profile: d.profile ?? {},
  }));

// PF-123: whole test profiles of a development property. An existing one is left as it is (the engine
// stores the profile expanded from its preset, so it cannot be compared with the file): remove it with
// `bivrotha dev fixture rm` or --prune and apply again to store a changed one.
export const kind = {
  key: scopeKey,
  label: (i) => `${String(i.property ?? i.propertyId)}/${subjectOf(i)}`,
  property: true,
  compare: [],
  async list(ctx, desired) {
    const out: Item[] = [];
    for (const p of propIds(ctx, desired)) {
      let cursor: string | undefined;
      do {
        const page = (await ctx
          .call(
            "GET",
            `profiles/fixtures?property=${enc(p)}&limit=200${cursor ? `&cursor=${enc(cursor)}` : ""}`,
          )
          // a production property has no fixtures: the API answers 409 for it, which is no error of a listing
          .catch((e: unknown) => {
            if ((e as { code?: string }).code === "fixtures_non_production") return null;
            throw e;
          })) as Page | null;
        for (const f of page?.fixtures ?? [])
          out.push({
            name: f.subject,
            subject: f.subject,
            propertyId: p,
            profile: f.profile ?? {},
          });
        cursor = page?.nextCursor ?? undefined;
      } while (cursor);
    }
    return out;
  },
  create: put,
  update: put,
  remove: async (ctx, l) =>
    void (await ctx.call(
      "DELETE",
      `profiles/fixtures?property=${enc(String(l.propertyId))}&subject=${enc(subjectOf(l))}`,
    )),
} satisfies Adapter;

/** JSON Schema of the `profileFixtures` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Test profiles (PF-123) of a development property: a whole profile document for a subject, so reads of it answer from the document with `fixture: true` and need no events. PUT /profiles/fixtures per item. A production property is refused (409 fixtures_non_production). An existing test profile is left as it is: remove it (`bivrotha dev fixture rm`, or --prune) and apply again to change it.",
  items: {
    type: "object",
    additionalProperties: false,
    required: ["subject", "profile"],
    properties: {
      name: { type: "string", description: "Display name in the plan; defaults to the subject." },
      property: { $ref: "#/$defs/propertyRef", description: "The development property." },
      propertyId: { type: "string", format: "uuid" },
      subject: {
        type: "string",
        minLength: 1,
        maxLength: 256,
        description: "The subject as a read names it, e.g. `account:test_buyer_1`.",
      },
      profile: {
        type: "object",
        description:
          "The profile document: `preset` (cold, buyer, seller, buyer_and_seller, heavy) and any of traits, aspects, affinities, interests, preferences, segments, predictions, computed, state, consent, activity, identities, groups. Up to 1 MB.",
        additionalProperties: true,
      },
    },
  },
};
