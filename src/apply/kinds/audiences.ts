import { hasNameRefs, resolveNames } from "../audienceRefs.ts";
import {
  type Adapter,
  bareField,
  type Ctx,
  enc,
  type Item,
  rest,
  rowsOf,
  without,
} from "./_lib.ts";

/** Position in the apply order (properties first: others reference them). A new kind picks a free number. */
export const order = 40;

/**
 * AJ-17: `apply --dry-run` (and `plan`) say what a create or an edit would do to the people in the
 * audience, from the API's own dry run (`?dryRun=1`), which writes nothing.
 */
const base = rest("audiences", {
  // `emit` says how to apply the change; the API does not store it, so it is never compared
  writeOnly: ["emit"],
  async note(ctx, d) {
    // an audience that reads one this run has not created yet cannot be dry-run
    const item = await named(ctx, d).catch(() => null);
    if (!item) return null;
    const live = rowsOf(await ctx.call("GET", "audiences")).find((r) => r.name === d.name);
    const body = without(item, "property");
    const r = (await (live
      ? ctx.call("PUT", `audiences/${enc(String(live.id))}?dryRun=1`, body)
      : ctx.call("POST", "audiences?dryRun=1", body))) as {
      dryRun?: boolean;
      wouldEnter?: number | null;
      wouldExit?: number | null;
      size?: number | null;
      sizeAfter?: number | null;
      belowKMin?: boolean;
    } | null;
    // an older API ignores dryRun (it would have written): nothing to say
    if (r?.dryRun !== true || r.wouldEnter === undefined) return null;
    if (r.belowKMin)
      return "would add or remove fewer people than the audience's k floor; the numbers are withheld";
    const after =
      r.sizeAfter === null || r.sizeAfter === undefined
        ? ""
        : ` (size ${r.size} -> ${r.sizeAfter})`;
    const silent = d.emit === "none" ? ", without notifying anyone" : "";
    return `would add ${r.wouldEnter} and remove ${r.wouldExit} people${after}${silent}`;
  },
}) satisfies Adapter;

/**
 * AJ-7: `{"type":"audience","name":"staff"}` is turned into the audience's id before the write. The
 * audiences of the file are applied in reading order (plan.ts), so one created in this run exists.
 */
async function named(ctx: Ctx, d: Item): Promise<Item> {
  if (!hasNameRefs(d)) return d;
  const ids = new Map(
    rowsOf(await ctx.call("GET", "audiences")).map((r) => [String(r.name), String(r.id)] as const),
  );
  const { item, unresolved } = resolveNames(d, ids);
  if (unresolved.length)
    throw new Error(`"${d.name}": no audience named ${unresolved.map((n) => `"${n}"`).join(", ")}`);
  return item;
}

/** The API fills in `absent: "unknown"` on a definition and `where: []` on an event leaf. */
const shorten = bareField(
  "definition",
  (k, v) =>
    (k === "where" && Array.isArray(v) && v.length === 0) || (k === "absent" && v === "unknown"),
);

export const kind: Adapter = {
  ...base,
  view: shorten,
  list: async (ctx, desired) => (await base.list(ctx, desired)).map(shorten),
  // a name has to be looked up first, so such an item cannot be part of an atomic apply
  request: (ctx, op, d, l) =>
    d && hasNameRefs(d) ? null : (base.request?.(ctx, op, d, l) ?? null),
  create: async (ctx, d) => base.create(ctx, await named(ctx, d)),
  update: async (ctx, d, l) => base.update(ctx, await named(ctx, d), l),
};

/** JSON Schema's `then`, as a key the thenable lint cannot read. */
const THEN = "then";

/** JSON Schema of the `audiences` key of the config file (schema/config.v1.json is generated from these). */
export const schema = {
  type: "array",
  items: {
    type: "object",
    required: ["name"],
    if: { required: ["unit"], properties: { unit: { const: "group" } } },
    [THEN]: { properties: { groupId: false } },
    properties: {
      name: {
        $ref: "#/$defs/name",
      },
      description: {
        type: "string",
        maxLength: 500,
        description: "AJ-21: what the audience is for, shown in the audience list.",
      },
      definition: {
        $ref: "#/$defs/json",
      },
      purpose: {
        $ref: "#/$defs/purpose",
      },
      kMin: {
        type: "integer",
        minimum: 1,
      },
      unit: {
        enum: ["person", "group"],
        description: "What is evaluated: a person (default) or a group of groupKind (MK-4).",
      },
      groupKind: {
        type: "string",
        pattern: "^[a-z][a-z0-9_]{0,31}$",
        description: "The kind of group; required when unit is group.",
      },
      groupId: {
        type: "string",
        minLength: 1,
        maxLength: 256,
        description:
          "MK-7: the group that owns the audience (unit person only): its rules read that group's events and relationship traits, never data about the whole org.",
      },
      activationRole: {
        type: "string",
        pattern: "^[a-z][a-z0-9_]{0,31}$",
        description:
          "Group audiences only: the member role the audience is activated to (default owner).",
      },
      propertyIds: {
        type: "array",
        items: { type: "string", format: "uuid" },
        maxItems: 20,
        description:
          "AJ-12: count the events of these properties only (default: every property of the organization). Traits, preferences and scores stay organization-wide.",
      },
      enterAfterSecs: {
        type: "integer",
        minimum: 0,
        maximum: 604800,
        description:
          "AJ-16: seconds a person must match before entering the audience (0 = at once). A person who stops matching sooner never enters.",
      },
      exitGraceSecs: {
        type: "integer",
        minimum: 0,
        maximum: 604800,
        description:
          "AJ-16: seconds a person must stop matching before leaving the audience (0 = at once). A person who matches again sooner never leaves.",
      },
      emit: {
        type: "string",
        enum: ["all", "none"],
        description:
          "AJ-17: `none` applies a definition change to everyone already in or out of the audience without sending audience_entered or audience_exited, notifying destinations or starting journeys. Default `all`. Not stored: it only says how this apply is carried out.",
      },
    },
  },
};
