import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 110;

export const resource: Resource = {
  name: "destinations",
  aliases: ["destination", "dest"],
  path: "destinations",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PUT",
  actions: { test: ["POST", "test"], resume: ["POST", "resume"] },
};
