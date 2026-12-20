import { has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";
import { GROUP_BENCHMARK_HELP } from "./group-benchmark.ts";
import { GROUP_TOKEN_HELP } from "./group-token.ts";

const enc = encodeURIComponent;

export const GROUP_SUBJECT_HELP = `bivrotha group subject <group> <subject> [--purpose p]
  What one group (a store, a seller) knows about one person, built only from events that name that
  group (GET /v1/groups/{group}/subjects/{subject}; needs the property secret or a group token).
bivrotha group subject <group> <subject> set --data '{"tier":"gold","note":null}'
  Merge the traits the group keeps about the person (PUT; a null removes a key).
bivrotha group subject <group> <subject> clear
  Remove them all (DELETE).`;

/** `bivrotha group subject <group> <subject> [set|clear]`: the relationship read and its traits. */
export function groupSubject(e: Env): Promise<unknown> {
  const a = e.args;
  const group = need(a, 2, GROUP_SUBJECT_HELP);
  const subject = need(a, 3, GROUP_SUBJECT_HELP);
  const path = `v1/groups/${enc(group)}/subjects/${enc(subject)}`;
  const c = client(e.ctx(), e.fetch);
  const verb = a.pos[4];
  if (verb === undefined) {
    if (has(a, "--purpose") && !str(a, "--purpose")) throw usage("--purpose <purpose>");
    const purpose = str(a, "--purpose");
    return c.edge("GET", path, { query: purpose ? { purpose } : {} });
  }
  if (verb === "set") return c.edge("PUT", path, { body: { traits: readBody(a) } });
  if (verb === "clear") return c.edge("DELETE", path);
  throw usage(GROUP_SUBJECT_HELP);
}

export const command: Command = {
  names: ["group", "groups"],
  when: (a) => a.pos[1] === "subject",
  run: groupSubject,
  summary: "group subject|token|policy ...  what a group knows about a person, its read tokens",
  help: { group: `${GROUP_SUBJECT_HELP}\n${GROUP_TOKEN_HELP}\n${GROUP_BENCHMARK_HELP}` },
  complete: { group: ["subject", "token", "policy", "benchmark"] },
};
