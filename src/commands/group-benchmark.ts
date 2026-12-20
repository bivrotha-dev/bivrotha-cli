import { need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";

export const GROUP_BENCHMARK_HELP = `bivrotha group benchmark list
  The benchmark definitions between groups (GET /api/v1/profiles/groups/benchmarks).
bivrotha group benchmark set --data '{"name":"sell_through","kind":"store","metric":"sell_through_90d","cohortBy":["platform"],"minGroups":20}'
  Define or replace one (PUT). A cohort under minGroups (5..10000, default 20) has no quartiles and
  no percentile. epsilon (a positive number) adds noise and shows each group only its quartile band.
bivrotha group benchmark get <name> [--group <group>] [--at YYYY-MM-DD]
  Where a group stands among its cohort (status ok, cohort_too_small, no_value, opted_out), or
  without --group the cohorts of the day with their quartiles.
bivrotha group benchmark delete <name>
  Remove the definition and its results.`;

/** `bivrotha group benchmark list|set|get|delete` (MK-15). */
export async function groupBenchmark(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const verb = a.pos[2] ?? "list";
  const path = "profiles/groups/benchmarks";
  if (verb === "list") return c.mgmt("GET", path, { list: true });
  if (verb === "set") return c.mgmt("PUT", path, { body: readBody(a) });
  if (verb === "get") {
    const query: Record<string, string> = { name: need(a, 3, GROUP_BENCHMARK_HELP) };
    const group = str(a, "--group");
    const day = str(a, "--at");
    if (group) query.group = group;
    if (day) query.day = day;
    return c.mgmt("GET", `${path}/results`, { query });
  }
  if (verb === "delete")
    return c.mgmt("DELETE", path, { query: { name: need(a, 3, GROUP_BENCHMARK_HELP) } });
  throw usage(GROUP_BENCHMARK_HELP);
}

export const command: Command = {
  names: ["group", "groups"],
  when: (a) => a.pos[1] === "benchmark" || a.pos[1] === "benchmarks",
  run: groupBenchmark,
  summary: "group benchmark list|set|get|delete  rank the groups of one kind against each other",
};
