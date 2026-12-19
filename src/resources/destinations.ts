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
  // CS-65: `test <id> [--subject s] [--data '{"event":{"name":"purchase","attributes":{...}}}']`
  actionBody: ["test"],
  actionFlags: { test: { "--subject": "subject" } },
  note:
    "test <id> sends one event: synthetic by default (personal data in a --data sample is redacted); " +
    "--subject <subject> sends that person's latest event (--data '{\"event\":{\"name\":...}}' picks the name) only if they consent to the destination's purpose (409 consent_required otherwise)",
};
