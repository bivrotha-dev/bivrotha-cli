import { type Args, need, str, usage } from "../args.ts";
import type { Client } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 130;

const SHADOW = "bivrotha transformations shadow <name> <version> [start --minutes 1..1440 | stop]";
const TEST = "bivrotha transformations test <name> (--recent N [--event-name e] | --data {event})";

const whole = (a: Args, flag: string, lo: number, hi: number): number => {
  const v = str(a, flag);
  const n = Number(v);
  if (v === undefined || !Number.isInteger(n) || n < lo || n > hi)
    throw usage(`${flag} is a whole number from ${lo} to ${hi}`);
  return n;
};

/** shadow <name> <version> [start|stop]: the report, start (needs --minutes) or stop of a shadow run. */
const shadow = (c: Client, a: Args) => {
  const name = need(a, 2, SHADOW);
  const version = Number(a.pos[3]);
  if (!Number.isInteger(version) || version < 1) throw usage(SHADOW);
  const path = `transformations/${encodeURIComponent(name)}/versions/${version}/shadow`;
  const act = a.pos[4] ?? "status";
  if (act === "start")
    return c.mgmt("POST", path, { body: { minutes: whole(a, "--minutes", 1, 1440) } });
  if (act === "stop") return c.mgmt("DELETE", path);
  if (act !== "status") throw usage(SHADOW);
  return c.mgmt("GET", path);
};

/** test <name>: one sample (--data/--file {event}) or the newest events (--recent N). */
const test = (c: Client, a: Args) => {
  const name = need(a, 2, TEST);
  const body: Record<string, unknown> = readBody(a);
  if (str(a, "--recent") !== undefined) {
    if (body.event) throw usage(TEST);
    const eventName = str(a, "--event-name");
    body.recent = {
      limit: whole(a, "--recent", 1, 100),
      ...(eventName ? { eventName } : {}),
      ...(c.ctx.property ? { propertyId: c.ctx.property } : {}),
    };
  } else if (!body.event && !body.draft) throw usage(TEST);
  if (str(a, "--revision") !== undefined) body.version = whole(a, "--revision", 1, 1e9);
  return c.mgmt("POST", `transformations/${encodeURIComponent(name)}/test`, { body });
};

export const resource: Resource = {
  name: "transformations",
  aliases: ["transformation", "tx"],
  path: "transformations",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  update: "PUT",
  actions: {
    failures: ["GET", "failures"],
    stats: ["GET", "stats"],
    replay: ["POST", "failures/replay"],
  },
  actionFlags: {
    failures: {
      "--revision": "version",
      "--from": "from",
      "--to": "to",
      "--limit": "limit",
      "--cursor": "cursor",
    },
    stats: { "--hours": "hours", "--revision": "version" },
  },
  actionBody: ["replay"],
  custom: { shadow, test },
  note:
    "failures <name> [--revision v] [--from t] [--to t] [--limit n]; replay <name> --data " +
    "'{\"ids\":[…]}'; stats <name> [--hours 24] [--revision v]; shadow <name> <version> " +
    "[start --minutes 10 | stop]; test <name> --recent 100 [--event-name e] tries the saved " +
    "transformation on the newest accepted events (or --data '{\"event\":{…}}' for one sample)",
};
