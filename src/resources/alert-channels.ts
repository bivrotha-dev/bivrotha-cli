import { str, usage } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 460;

const USE = "bivrotha alert-channels deliveries <id> [--outcome sent|retry|failed] [--limit n]";

export const resource: Resource = {
  name: "alert-channels",
  aliases: ["alert-channel"],
  path: "observability/channels",
  verbs: ["list", "get", "create", "delete"],
  key: "id",
  getById: true,
  custom: {
    // the delivery log is one route for every channel, filtered by endpoint
    deliveries: (c, a) => {
      const id = a.pos[2];
      if (!id) throw usage(USE);
      return c.mgmt("GET", "observability/deliveries", {
        query: { endpointId: id, outcome: str(a, "--outcome"), limit: str(a, "--limit") },
      });
    },
  },
  why: { update: "delete the channel and add it again" },
  note:
    "where alerts are sent (email, webhook, chat); webhook channels show their signingSecret. " +
    "deliveries <id> lists what was sent to one channel and the queue lag",
};
