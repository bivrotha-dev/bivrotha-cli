import type { Adapter, Ctx, Item } from "./_lib.ts";

/** Position in the apply order (next to the other org-wide settings). */
export const order = 258;

// RC-93: the five events the platform sends when a catalog item changes, one set of switches and
// caps per org: GET/PUT /catalogs/triggers. A trigger the file does not name is left as it is.
const NAMES = [
  "item_price_dropped",
  "item_back_in_stock",
  "item_sold",
  "new_item_from_followed_owner",
  "item_matched",
] as const;
const INTERACTIONS = ["item_saved", "offer_made", "item_added", "item_viewed"] as const;
/** The interactions each trigger reads when the file names none (empty: not about interactions). */
const DEFAULT_INTERACTIONS: Record<string, readonly string[]> = {
  item_price_dropped: INTERACTIONS,
  item_back_in_stock: INTERACTIONS,
  item_sold: ["item_saved", "offer_made", "item_added"],
  new_item_from_followed_owner: [],
  item_matched: [],
};
const CAP = { max: 3, perSecs: 86_400 };
const SUBJECT_CAP = { max: 5, perSecs: 86_400 };

type Cap = { max: number; perSecs: number };
type Trigger = {
  enabled?: boolean;
  catalogs?: string[];
  interactions?: string[];
  windowDays?: number;
  minDropPct?: number;
  purpose?: string;
  cap?: Cap;
};

const triggers = (v: unknown): Record<string, Trigger> =>
  v && typeof v === "object" ? (v as Record<string, Trigger>) : {};

/** One trigger with every setting spelled out, so a file that names a default is in sync. */
const full = (name: string, t: Trigger): Trigger => ({
  enabled: t.enabled === true,
  catalogs: t.catalogs ?? [],
  interactions: t.interactions ?? [...(DEFAULT_INTERACTIONS[name] ?? [])],
  windowDays: t.windowDays ?? 60,
  ...(name === "item_price_dropped" ? { minDropPct: t.minDropPct ?? 5 } : {}),
  purpose: t.purpose ?? "marketing",
  cap: t.cap ?? { ...CAP },
});

const normalise = (v: unknown): Record<string, Trigger> =>
  Object.fromEntries(
    NAMES.filter((n) => triggers(v)[n]).map((n) => [n, full(n, triggers(v)[n] as Trigger)]),
  );

export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  compare: ["triggers", "subjectCap"],
  check(raw) {
    for (const [name, t] of Object.entries(triggers(raw.triggers))) {
      if (!(NAMES as readonly string[]).includes(name))
        throw new Error(
          `catalog_triggers: triggers.${name} is not a trigger; one of ${NAMES.join(", ")}`,
        );
      if (typeof t?.enabled !== "boolean")
        throw new Error(`catalog_triggers: triggers.${name}.enabled must be true or false`);
      if (t.minDropPct !== undefined && name !== "item_price_dropped")
        throw new Error(
          `catalog_triggers: triggers.${name}.minDropPct applies to item_price_dropped only`,
        );
      if (t.interactions?.length && !(DEFAULT_INTERACTIONS[name] ?? []).length)
        throw new Error(`catalog_triggers: triggers.${name} does not read interactions`);
      for (const i of t.interactions ?? [])
        if (!(INTERACTIONS as readonly string[]).includes(i))
          throw new Error(
            `catalog_triggers: triggers.${name}.interactions: ${i} is not one of ${INTERACTIONS.join(", ")}`,
          );
      const c = t.cap;
      if (
        c &&
        !(Number.isInteger(c.max) && c.max >= 1 && Number.isInteger(c.perSecs) && c.perSecs >= 60)
      )
        throw new Error(
          `catalog_triggers: triggers.${name}.cap needs max (1 or more) and perSecs (60 or more)`,
        );
    }
    const s = raw.subjectCap as Cap | undefined;
    if (
      s &&
      !(Number.isInteger(s.max) && s.max >= 1 && Number.isInteger(s.perSecs) && s.perSecs >= 60)
    )
      throw new Error(
        "catalog_triggers: subjectCap needs max (1 or more) and perSecs (60 or more)",
      );
  },
  async list(ctx, desired) {
    const j = (await ctx.call("GET", "catalogs/triggers")) as {
      triggers?: Record<string, { enabled: boolean; settings: Omit<Trigger, "enabled"> }>;
      subjectCap?: Cap;
    } | null;
    if (!j) return [];
    // only the triggers the file names: the others are not managed by it
    const named = triggers(desired[0]?.triggers);
    const live: Record<string, Trigger> = {};
    for (const n of NAMES) {
      const t = j.triggers?.[n];
      if (t && named[n]) live[n] = { enabled: t.enabled, ...t.settings };
    }
    return [
      {
        name: "default",
        triggers: normalise(live),
        subjectCap: j.subjectCap ?? { ...SUBJECT_CAP },
      },
    ];
  },
  create: (ctx, d) => put(ctx, d),
  update: (ctx, d) => put(ctx, d),
  view: (d) => ({
    ...d,
    triggers: normalise(d.triggers),
    subjectCap: d.subjectCap ?? { ...SUBJECT_CAP },
  }),
} satisfies Adapter;

async function put(ctx: Ctx, d: Item) {
  await ctx.call("PUT", "catalogs/triggers", {
    orgId: ctx.org,
    triggers: normalise(d.triggers),
    subjectCap: d.subjectCap ?? { ...SUBJECT_CAP },
  });
}

const cap = {
  type: "object",
  additionalProperties: false,
  required: ["max", "perSecs"],
  properties: {
    max: { type: "integer", minimum: 1, description: "Events allowed in the period." },
    perSecs: { type: "integer", minimum: 60, description: "The period in seconds, 60 or more." },
  },
};

/** JSON Schema of the `catalog_triggers` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "Catalog triggers (RC-93), one set per org: item_price_dropped, item_back_in_stock, item_sold, new_item_from_followed_owner and item_matched, each switched on or off with its audience and cap. PUT /catalogs/triggers. A trigger the file does not name is left as it is; one named with a setting left out has that setting's default. Switching a trigger on starts it at the newest catalog change.",
  properties: {
    triggers: {
      type: "object",
      additionalProperties: false,
      properties: Object.fromEntries(
        NAMES.map((n) => [
          n,
          {
            type: "object",
            additionalProperties: false,
            required: ["enabled"],
            properties: {
              enabled: { type: "boolean" },
              catalogs: {
                type: "array",
                items: { type: "string" },
                description: "Catalogs whose changes count. Default: all.",
              },
              ...((DEFAULT_INTERACTIONS[n] ?? []).length
                ? {
                    interactions: {
                      type: "array",
                      minItems: 1,
                      items: { enum: [...INTERACTIONS] },
                      description:
                        "Interactions that make a person concerned. Default per trigger.",
                    },
                  }
                : {}),
              windowDays: {
                type: "integer",
                minimum: 1,
                maximum: 365,
                description: "How far back an interaction counts. Default 60.",
              },
              ...(n === "item_price_dropped"
                ? {
                    minDropPct: {
                      type: "number",
                      minimum: 0,
                      maximum: 100,
                      description: "The smallest drop, in percent. Default 5.",
                    },
                  }
                : {}),
              purpose: {
                type: "string",
                description: "The purpose the consent check uses. Default marketing.",
              },
              cap: {
                ...cap,
                description: "Most events of this trigger per person. Default 3 a day.",
              },
            },
          },
        ]),
      ),
    },
    subjectCap: {
      ...cap,
      description: "Most events of all triggers together per person. Default 5 a day.",
    },
  },
  additionalProperties: false,
};
