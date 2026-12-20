import type { Command } from "../command.ts";
import { dimensions } from "./dimensions.ts";

const HELP = `bivrotha analytics dimensions list
bivrotha analytics dimensions set <path>[@<event>] [<path>[@<event>] ...]
bivrotha analytics dimensions backfill <path>[@<event>] [--from 30d --to now]
  The same as 'bivrotha dimensions ...' (AJ-92): the attribute paths kept on every stored event as
  analytics dimensions. 'set' replaces the whole list (schemas.manage); 'backfill' recovers, for older
  events, only the value their stored row still holds.`;

/** `bivrotha analytics dimensions list|set|backfill`: the plan's spelling of `bivrotha dimensions`. */
export const command: Command = {
  names: ["analytics"],
  // other `analytics` words go to the next command or the management resource of that name
  when: (a) => a.pos[1] === "dimensions",
  run: (e) => dimensions(e, 2),
  summary: "analytics dimensions list|set|backfill: the same as `dimensions`",
  help: { analytics: HELP },
  complete: { analytics: ["dimensions"] },
};
