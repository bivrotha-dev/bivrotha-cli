import { has, need } from "../args.ts";
import { readBody } from "../resources.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1170;

const enc = encodeURIComponent;

/** The destinations an audience is sent to (bindings of an audience to a destination). */
export const resource: Resource = {
  name: "audience-destinations",
  aliases: ["audience-destination", "bindings"],
  path: "audiences",
  verbs: [],
  key: "path",
  why: {
    get: "list <audienceId> shows the bindings",
    create: "use add <audienceId> --data '{...}'",
    update: "remove the binding and add it again",
    delete: "use remove <audienceId> <bindingId>",
  },
  custom: {
    list: (c, a) =>
      c.mgmt(
        "GET",
        `audiences/${enc(need(a, 2, "bivrotha audience-destinations list <audienceId>"))}/destinations`,
      ),
    // add <audienceId> --data '{"destinationId":"...","config":{"list_id":"123"},"events":["audience_entered"],"sync":true}'
    // or the webhook form --data '{"type":"webhook","url":"https://...","events":["audience_entered"]}' (the secret is shown once)
    add: (c, a) =>
      c.mgmt(
        "POST",
        `audiences/${enc(need(a, 2, "bivrotha audience-destinations add <audienceId> --data '{...}'"))}/destinations`,
        {
          body: readBody(a),
        },
      ),
    remove: (c, a) =>
      c.mgmt(
        "DELETE",
        `audiences/${enc(need(a, 2, "bivrotha audience-destinations remove <audienceId> <bindingId>"))}/destinations/${enc(need(a, 3, "bivrotha audience-destinations remove <audienceId> <bindingId>"))}`,
      ),
    test: (c, a) =>
      c.mgmt(
        "POST",
        `audiences/${enc(need(a, 2, "bivrotha audience-destinations test <audienceId> <bindingId>"))}/destinations/${enc(need(a, 3, "bivrotha audience-destinations test <audienceId> <bindingId>"))}/test`,
      ),
    // rotate-secret <destinationId> [--finish]: both secrets sign until --finish
    "rotate-secret": (c, a) =>
      c.mgmt(
        "POST",
        `destinations/${enc(need(a, 2, "bivrotha audience-destinations rotate-secret <destinationId> [--finish]"))}/rotate-secret`,
        { body: { finish: has(a, "--finish") } },
      ),
  },
  note:
    'list <audienceId> shows where an audience is sent; add <audienceId> --data \'{"destinationId":"<id>","config":{"list_id":"123"}}\' binds it to an existing destination ' +
    '(or --data \'{"type":"webhook","url":"https://...","events":["audience_entered"]}\' for a signed webhook, whose secret is shown once); ' +
    "remove|test <audienceId> <bindingId>; rotate-secret <destinationId> [--finish] rotates a signed webhook's secret (the old one keeps signing until --finish)",
};
