import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1300;

export const resource: Resource = {
  name: "drains",
  aliases: ["drain", "log-drains", "log-drain"],
  path: "log-drains",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  actions: { test: ["POST", "test"] },
  note:
    "log drains ship the requests, deliveries, alerts or audit stream to an HTTPS intake or an S3-compatible bucket; " +
    "create takes --data '{\"kind\":\"https\",\"name\":\"intake\",\"stream\":\"requests\",\"config\":{\"url\":\"https://…\"},\"secrets\":{\"token\":\"…\"}}'. " +
    "update <id> --data '{\"enabled\":true}' switches a disabled drain back on; test <id> sends one sample record",
};
