import { usage } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1170;

export const resource: Resource = {
  name: "milestones",
  aliases: ["milestone"],
  path: "milestones",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  create: "PUT",
  update: "PUT-collection",
  singleton: true,
  custom: {
    // the route removes one milestone by ?key=; an item path (/milestones/{id}) has no route
    delete: (c, a) => {
      const key = a.pos[2];
      if (!key) throw usage("bivrotha milestones delete <key>");
      return c.mgmt("DELETE", "milestones", { query: { key } });
    },
  },
  note:
    "first-time events in stage order (MK-18); update replaces the list: " +
    '--data \'{"stageAspect":"account.onboarding_stage","milestones":[{"key":"signup","event":"signup","stageValue":"profile"}]}\'; ' +
    "delete <key> removes one milestone and the times it left on profiles",
};
