import { has, need, str } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const enc = encodeURIComponent;

/**
 * MK-9: an audience evaluated per group (`definition.parameter: "group"`).
 * `audience members <id> --group g [--subject s] [--purpose p] [--limit n] [--cursor c]` reads one
 * group's members, or whether one subject is in the group (the edge answer); `audience groups <id>
 * [--limit n]` lists the groups with the most members. `audience members` without --group stays
 * with lookup.ts.
 */
export async function audienceGroups(e: Env): Promise<unknown> {
  const id = need(e.args, 2, "bivrotha audience groups <audienceId> [--limit n]");
  return client(e.ctx(), e.fetch).mgmt("GET", `audiences/${enc(id)}/groups`, {
    query: { limit: str(e.args, "--limit") },
  });
}

export async function audienceGroupMembers(e: Env): Promise<unknown> {
  const id = need(
    e.args,
    2,
    "bivrotha audience members <audienceId> --group <group> [--subject s] [--purpose p]",
  );
  const group = str(e.args, "--group");
  const c = client(e.ctx(), e.fetch);
  const subject = str(e.args, "--subject");
  if (subject)
    return c.edge("GET", `v1/segments/${enc(id)}/membership/${enc(subject)}`, {
      query: { group },
    });
  return c.mgmt("GET", `audiences/${enc(id)}/members`, {
    query: {
      group,
      limit: str(e.args, "--limit"),
      purpose: str(e.args, "--purpose"),
      cursor: str(e.args, "--cursor"),
    },
  });
}

export const command: Command[] = [
  {
    names: ["audience", "audiences"],
    when: (a) => a.pos[1] === "groups",
    run: audienceGroups,
    help: {
      audience:
        "bivrotha audience groups <audienceId> [--limit n]   the groups with the most members",
    },
  },
  {
    names: ["audience", "audiences"],
    when: (a) => a.pos[1] === "members" && has(a, "--group"),
    run: audienceGroupMembers,
  },
];
