import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1170;

export const resource: Resource = {
  name: "milestones",
  aliases: ["milestone"],
  path: "milestones",
  verbs: ["list", "get", "create", "update"],
  key: "path",
  create: "PUT",
  update: "PUT-collection",
  singleton: true,
  note:
    "first-time events in stage order (MK-18); update replaces the list: " +
    '--data \'{"stageAspect":"account.onboarding_stage","milestones":[{"key":"signup","event":"signup","stageValue":"profile"}]}\'',
};
