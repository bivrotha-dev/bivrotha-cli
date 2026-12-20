import { has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";
import { groupFilters } from "./lookup.ts";

const enc = encodeURIComponent;

export const GROUP_HIERARCHY_HELP = `bivrotha group set <groupId> --parent <groupId>|null [--data '{...}']
bivrotha group list [--kind k] [--parent <groupId>] [--member s [--role r]] [--trait key=value]
bivrotha group get <groupId> [--rollup self|descendants]
  A group id written kind:id carries its kind (store:981). --parent puts a group under another one (null
  removes it); a parent that would make a loop, or a chain of more than 5 ancestors, is refused. get shows
  parent, ancestors and children, and --rollup descendants rolls up every group below it, each person once.`;

/** A flag's value; a flag given with no value is a usage error. */
function val(e: Env, flag: string): string | undefined {
  if (e.args.flags.get(flag) === true) throw usage(`${flag} needs a value`);
  return str(e.args, flag);
}

/** `group set --parent`, `group list --parent` and `group get --rollup` (EV-93). */
export function groupHierarchy(e: Env): Promise<unknown> {
  const a = e.args;
  const sub = a.pos[1];
  const c = client(e.ctx(), e.fetch);
  const parent = val(e, "--parent");
  if (sub === "list") {
    const query = {
      ...(str(a, "--limit") ? { limit: str(a, "--limit") } : {}),
      ...(str(a, "--after") ? { after: str(a, "--after") } : {}),
      ...(str(a, "--cursor") ? { cursor: str(a, "--cursor") } : {}),
      ...(str(a, "--sort") ? { sort: str(a, "--sort") } : {}),
      ...(str(a, "--search") ? { search: str(a, "--search") } : {}),
      ...groupFilters(a),
      ...(parent ? { parent } : {}),
    };
    return c.edge("GET", "v1/groups", { query });
  }
  const id = need(a, 2, GROUP_HIERARCHY_HELP);
  if (sub === "set") {
    const body = readBody(a);
    if (parent !== undefined) body.parent = parent === "null" ? null : parent;
    return c.edge("PUT", `v1/groups/${enc(id)}`, { body });
  }
  const rollup = val(e, "--rollup");
  if (rollup !== "self" && rollup !== "descendants")
    throw usage("--rollup is self or descendants");
  const query = {
    rollup,
    ...(str(a, "--purpose") ? { purpose: str(a, "--purpose") } : {}),
    ...(str(a, "--limit") ? { limit: str(a, "--limit") } : {}),
    ...(str(a, "--after") ? { after: str(a, "--after") } : {}),
  };
  return c.edge("GET", `v1/groups/${enc(id)}`, { query });
}

export const command: Command = {
  names: ["group", "groups"],
  when: (a) =>
    (a.pos[1] === "set" && has(a, "--parent")) ||
    (a.pos[1] === "list" && has(a, "--parent")) ||
    (a.pos[1] === "get" && has(a, "--rollup")),
  run: groupHierarchy,
  summary: "group set --parent, group list --parent, group get --rollup: group hierarchy",
  help: { group: GROUP_HIERARCHY_HELP },
};
