import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 20;

export const resource: Resource = {
  name: "properties",
  aliases: ["property", "props"],
  path: "properties",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  onOffFlags: { "--test-mode": "testMode" },
  update: "PUT",
  actions: { verify: ["POST", "verify"] },
};
