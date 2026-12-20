import { type Args, usage } from "../args.ts";
import type { Resource } from "./_types.ts";

const LEVELS = ["none", "weak", "normal", "strong"];
const ROLE = /^[a-z][a-z0-9_]{0,31}$/;

/** PF-18: --interest-signal <level> and a repeatable --role-signal role=level, checked like the body. */
function signalBody(a: Args): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const level = a.flags.get("--interest-signal");
  if (level !== undefined) {
    if (typeof level !== "string" || !LEVELS.includes(level))
      throw usage(`--interest-signal is one of ${LEVELS.join(", ")}`);
    out.interestSignal = level;
  }
  const roles: Record<string, string> = {};
  for (const pair of a.all.get("--role-signal") ?? []) {
    const [role = "", lv = "", ...rest] = pair.split("=");
    if (rest.length || !ROLE.test(role) || !LEVELS.includes(lv))
      throw usage(
        `--role-signal role=level (a lower-case role slug; level is one of ${LEVELS.join(", ")})`,
      );
    roles[role] = lv;
  }
  if (Object.keys(roles).length > 20) throw usage("--role-signal: at most 20 roles");
  if (Object.keys(roles).length) out.interestSignalByRole = roles;
  return out;
}

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 270;

export const resource: Resource = {
  name: "schema-settings",
  path: "schemas/settings",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "eventName",
  // EV-57: --property reads and writes the settings of that property (its row over the org's)
  property: true,
  create: "PUT",
  deleteAs: (id) => ({
    body: {
      eventName: id,
      compatibility: "major",
      sensitive: {},
      interestSignal: "normal",
      interestSignalByRole: {},
      deprecated: null,
      aliases: [],
      fieldAliases: {},
      deprecatedFields: {},
    },
  }),
  update: "PUT-collection",
  flagBody: signalBody,
  note:
    'update <event> --data \'{"compatibility":"minor"}\' sets an event\'s schema settings; ' +
    'update <event> --data \'{"interestSignal":"none","interestSignalByRole":{"buyer":"normal"}}\' ' +
    "sets how much the event builds interest, overall and per context.role (PF-18); " +
    "the same with flags: update <event> --interest-signal none --role-signal staff=none " +
    "(--role-signal repeats); " +
    'update <event> --data \'{"aliases":["old_name"],"fieldAliases":{"old_attr":"new_attr"}}\' renames an event ' +
    "and an attribute: the edge stores a send under the old name under the new one and warns renamed:use_<name> (EV-60); " +
    'update <event> --data \'{"deprecated":{"since":"2026-12-19T00:00:00Z","sunset":"2027-03-01T00:00:00Z","replacement":"new_name"}}\' ' +
    "marks it deprecated (deprecatedFields does the same for attributes; after the sunset the use follows the schema mode); " +
    "delete <event> restores the defaults; list also shows the fields the vocabulary restricts " +
    "by default (source vocabulary, such as a seller's cost) and what is restricted now (effective); " +
    "--property <id> scopes to one property",
};
