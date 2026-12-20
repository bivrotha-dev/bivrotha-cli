import { functionBody } from "../function-flags.ts";
import { readBody } from "../resources.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 110;

export const resource: Resource = {
  name: "destinations",
  aliases: ["destination", "dest"],
  path: "destinations",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  orgBody: true,
  getById: true,
  update: "PUT",
  actions: { test: ["POST", "test"], resume: ["POST", "resume"] },
  // CS-65: `test <id> [--subject s] [--data '{"event":{"name":"purchase","attributes":{...}}}']`
  actionBody: ["test"],
  actionFlags: { test: { "--subject": "subject" } },
  // IN-96: `create -f function.js --allowed-host api.vendor.example` makes a function destination
  flagBody: (a) => {
    const f = functionBody(a);
    return "function" in f && a.pos[1] === "create" ? { catalogId: "custom.function", ...f } : f;
  },
  // IN-96: `preview -f function.js --allowed-host h [--data '{"event":{"name":"..."}}']` runs the code, saves nothing
  custom: {
    preview: (c, a) =>
      c.mgmt("POST", "destinations/functions/preview", {
        body: { ...(c.ctx.org ? { orgId: c.ctx.org } : {}), ...readBody(a), ...functionBody(a) },
      }),
  },
  note:
    'create -f function.js --allowed-host api.vendor.example [--allowed-host ...] --name n --data \'{"consentPurpose":"analytics","events":["*"]}\' ' +
    "makes a destination whose request your JavaScript builds (catalog id custom.function; try the code first with `destination-function-preview create -f ...`); " +
    "test <id> sends one event: synthetic by default (personal data in a --data sample is redacted); " +
    "--subject <subject> sends that person's latest event (--data '{\"event\":{\"name\":...}}' picks the name) only if they consent to the destination's purpose (409 consent_required otherwise)",
};
