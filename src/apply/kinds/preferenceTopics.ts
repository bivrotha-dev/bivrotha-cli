import { type Adapter, byName, type Ctx, type Item, rowsOf } from "./_lib.ts";

/** Right after the preference definitions (270): topics may be switched by custom keys' journeys. */
export const order = 271;

const CHANNELS = ["email", "sms", "push", "in_app", "chat"] as const;

/** One registry row in the config's shape (MK-89: the topics people choose between). */
const row = (r: Record<string, unknown>): Item => ({
  name: String(r.key),
  label: r.label,
  description: r.description ?? "",
  defaults: r.defaults ?? {},
  required: r.required === true,
});

/** The API replaces the whole registry in one call, so every change reads, edits and writes it back. */
async function current(ctx: Ctx): Promise<Item[]> {
  const j = (await ctx.call("GET", "preferences/topics")) as { topics?: unknown[] } | null;
  return rowsOf(j?.topics ?? []).map(row);
}
async function write(ctx: Ctx, items: Item[]) {
  await ctx.call("PUT", "preferences/topics", {
    topics: items.map((t) => ({
      key: t.name,
      label: t.label,
      description: t.description ?? "",
      defaults: t.defaults ?? {},
      required: t.required === true,
    })),
  });
}

// MK-89: the topic registry. Bivrotha sets no defaults: each channel is on or off as you decide.
export const kind = {
  key: byName,
  compare: ["label", "description", "defaults", "required"],
  list: (ctx) => current(ctx),
  create: async (ctx, d) => write(ctx, [...(await current(ctx)), d]),
  update: async (ctx, d) =>
    write(
      ctx,
      (await current(ctx)).map((t) => (t.name === d.name ? d : t)),
    ),
  remove: async (ctx, l) =>
    write(
      ctx,
      (await current(ctx)).filter((t) => t.name !== l.name),
    ),
} satisfies Adapter;

/** JSON Schema of the `preferenceTopics` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  description:
    "Topics the preference centre offers (MK-89). A required topic is transactional: it ignores a pause and a topic opt-out.",
  items: {
    type: "object",
    required: ["name", "label"],
    additionalProperties: false,
    properties: {
      name: { type: "string", pattern: "^[a-z0-9_]{1,48}$" },
      label: { type: "string", minLength: 1, maxLength: 120 },
      description: { type: "string", maxLength: 500 },
      defaults: {
        type: "object",
        description: "What a person with no stated choice gets, per channel.",
        additionalProperties: false,
        properties: Object.fromEntries(CHANNELS.map((c) => [c, { type: "boolean" }])),
      },
      required: { type: "boolean" },
    },
  },
};
