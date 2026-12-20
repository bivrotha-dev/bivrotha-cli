import { has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha dimensions list
bivrotha dimensions set <path>[@<event>] [<path>[@<event>] ...]
bivrotha dimensions backfill <path>[@<event>] [--from 30d --to now]
  The attribute paths kept on every stored event as analytics dimensions (AJ-92); an event is * (every
  event) when none is named. 'set' replaces the whole list (schemas.manage): a path left out stops being
  kept on new events. Events keep up to 64 attributes, declared paths first, and nothing for an event
  that fails the sensitivity scan. 'backfill' recovers, for older events, only the value their stored row
  still holds; 'list' then shows recovered and missing (a value that is gone cannot come back).`;

const split = (word: string) => {
  const [path = "", ...rest] = word.split("@");
  return { event: rest.join("@") || "*", path };
};

/**
 * `list|set|backfill` of the declared analytics dimensions; `at` is where the word `list`, `set` or
 * `backfill` sits in the positional words (1 after `dimensions`, 2 after `analytics dimensions`).
 */
export async function dimensions(e: Env, at = 1): Promise<unknown> {
  const a = e.args;
  const op = a.pos[at];
  if (op !== "list" && op !== "set" && op !== "backfill") throw usage(USE);
  const c = client(e.ctx(), e.fetch);
  if (op === "list") return c.mgmt("GET", "analytics/dimensions");
  if (op === "set") {
    // no words and --clear: an empty list on purpose
    if (a.pos.length < at + 2 && !has(a, "--clear")) throw usage(USE);
    return c.mgmt("PUT", "analytics/dimensions", {
      body: { dimensions: a.pos.slice(at + 1).map(split) },
    });
  }
  const { event, path } = split(need(a, at + 1, USE));
  const from = str(a, "--from");
  const to = str(a, "--to");
  return c.mgmt("POST", "analytics/dimensions/backfill", {
    body: { event, path, ...(from ? { from } : {}), ...(to ? { to } : {}) },
  });
}

/** `dimensions list|set|backfill`: declared analytics dimensions. */
export const command: Command = {
  names: ["dimensions"],
  summary: "`dimensions list|set|backfill`: attribute paths kept on events as analytics dimensions",
  help: { dimensions: USE },
  complete: { dimensions: ["list", "set", "backfill"] },
  run: (e) => dimensions(e),
};
