import { type Adapter, type Ctx, enc, type Item, rowsOf } from "./_lib.ts";

/** Position in the apply order: before `schemas`, so an org's own schema of a standard event wins. */
export const order = 45;

// EV-47: the standard event vocabulary packs the org installs. `packs` names them (marketplace,
// app_lifecycle, live_commerce or core); applying registers the events of each pack the org has
// not registered yet (POST /schemas/vocabulary?pack=), leaving schemas that exist as they are.
type VocabDoc = { events?: { name: string; pack?: string }[] };

const version = (d: Item) => String(d.version ?? "v1");

/** The names of the events each pack holds, from the public vocabulary document. */
async function packEvents(ctx: Ctx, v: string): Promise<Map<string, string[]>> {
  const doc = (await ctx.call("GET", `events/vocabulary?version=${enc(v)}`)) as VocabDoc | null;
  const out = new Map<string, string[]>();
  for (const e of doc?.events ?? []) {
    const p = e.pack ?? "core";
    out.set(p, [...(out.get(p) ?? []), e.name]);
  }
  return out;
}

export const PACKS = ["core", "marketplace", "app_lifecycle", "live_commerce"];

const names = (d: Item): string[] => (Array.isArray(d.packs) ? (d.packs as string[]) : []);

const install = async (ctx: Ctx, d: Item, have: string[]) => {
  const merge = d.merge === true ? "&merge=true" : "";
  for (const pack of names(d))
    if (!have.includes(pack))
      await ctx.call(
        "POST",
        `schemas/vocabulary?version=${enc(version(d))}&pack=${enc(pack)}${merge}`,
      );
};

/** The org's standard-event packs. One per org. */
export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  check(raw) {
    const p = raw.packs;
    if (!Array.isArray(p) || p.length === 0 || p.some((x) => typeof x !== "string"))
      throw new Error("vocabulary.packs must be a list of pack names, e.g. [marketplace]");
  },
  compare: ["version", "packs"],
  writeOnly: ["merge"],
  // A pack counts as installed when the org has a schema for each of its events.
  async list(ctx, desired) {
    const d = desired[0];
    if (!d) return [];
    const v = version(d);
    const registered = new Set(
      rowsOf(await ctx.call("GET", "schemas")).map((r) => String(r.name ?? r.eventName ?? r.id)),
    );
    const events = await packEvents(ctx, v);
    const packs = names(d)
      .filter((p) => {
        const list = events.get(p) ?? [];
        return list.length > 0 && list.every((n) => registered.has(n));
      })
      .sort();
    return [{ name: "default", version: v, packs }];
  },
  create: (ctx, d) => install(ctx, d, []),
  update: (ctx, d, live) => install(ctx, d, names(live)),
  view: (d) => ({ ...d, version: version(d), packs: [...new Set(names(d))].sort() }),
} satisfies Adapter;

/** JSON Schema of the `vocabulary` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "The standard event packs the org installs (EV-47): applying registers the events of each named pack the org has no schema for yet; existing schemas are left alone. Removing a pack from the file removes nothing.",
  required: ["packs"],
  properties: {
    version: { type: "string", description: "The vocabulary version; default v1." },
    packs: {
      type: "array",
      minItems: 1,
      uniqueItems: true,
      items: { type: "string", enum: ["core", "marketplace", "app_lifecycle", "live_commerce"] },
    },
    merge: {
      type: "boolean",
      description:
        "Also add the vocabulary's fields missing from events the org registered itself, as optional fields.",
    },
  },
  additionalProperties: false,
};
