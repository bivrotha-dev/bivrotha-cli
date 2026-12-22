import { type Adapter, bareField, type Ctx, type Item } from "./_lib.ts";

/** The API fills in `where: []` and `scope: "profile"` on a milestone. */
const shorten = bareField(
  "milestones",
  (k, v) =>
    (k === "where" && Array.isArray(v) && v.length === 0) || (k === "scope" && v === "profile"),
);

/** Position in the apply order (after the profile panel). A new kind picks a free number. */
export const order = 300;

const FIELDS = ["stageAspect", "milestones"];

// MK-18: the org's first-time events in stage order; one document per org, saved as a whole.
export const kind = {
  key: () => "default",
  label: () => "default",
  singleton: true,
  compare: FIELDS,
  view: shorten,
  async list(ctx) {
    const j = (await ctx.call("GET", "milestones")) as Item | null;
    const rows = Array.isArray(j?.milestones) ? j.milestones : [];
    // an org with none saved has nothing to compare
    return rows.length
      ? [shorten({ name: "default", stageAspect: j?.stageAspect ?? undefined, milestones: rows })]
      : [];
  },
  create: (ctx, d) => save(ctx, d),
  update: (ctx, d) => save(ctx, d),
} satisfies Adapter;

const save = async (ctx: Ctx, d: Item) => {
  await ctx.call("PUT", "milestones", {
    ...(d.stageAspect ? { stageAspect: d.stageAspect } : {}),
    milestones: d.milestones ?? [],
  });
};

/** JSON Schema of the `milestones` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "object",
  description:
    "Milestones (MK-18): the first-time events of the org in stage order. The list replaces the saved one.",
  required: ["milestones"],
  additionalProperties: false,
  properties: {
    stageAspect: {
      type: "string",
      description: "An enum aspect that holds the stage, e.g. account.onboarding_stage.",
    },
    milestones: {
      type: "array",
      maxItems: 50,
      items: {
        type: "object",
        required: ["key", "event"],
        additionalProperties: false,
        properties: {
          key: { type: "string", pattern: "^[a-z0-9_]{1,64}$" },
          event: { type: "string", minLength: 1, maxLength: 128 },
          where: {
            type: "array",
            maxItems: 20,
            items: {
              type: "object",
              required: ["path", "op"],
              properties: {
                path: { type: "string", minLength: 1, maxLength: 256 },
                op: { type: "string" },
                value: {},
              },
            },
          },
          aspect: {
            type: "string",
            description: "A date or datetime aspect that receives the time.",
          },
          stageValue: { type: "string" },
          scope: { enum: ["profile", "group"] },
        },
      },
    },
  },
};
