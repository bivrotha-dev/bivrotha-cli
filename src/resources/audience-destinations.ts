import { type Args, has, need, str } from "../args.ts";
import { readBody } from "../resources.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1170;

const enc = encodeURIComponent;

const use = (verb: string, args: string) => `bivrotha audience-destinations ${verb} ${args}`;
const forAudience = (a: Args, usage: string) =>
  `audiences/${enc(need(a, 2, usage))}/destinations`;
const forAttachment = (a: Args, usage: string) =>
  `${forAudience(a, usage)}/${enc(need(a, 3, usage))}`;

/** `--remove` empties the list at the destination before the attachment goes; `--group` names the group of a per-group audience. */
const detachQuery = (a: Args): Record<string, string> => {
  const group = str(a, "--group");
  return { ...(has(a, "--remove") ? { remove: "true" } : {}), ...(group ? { group } : {}) };
};

const DETACH = use("detach", "<audienceId> <attachmentId> [--remove] [--group <group>]");
const ATTACH = use("attach", "<audienceId> --data '{...}'");

/** The destinations an audience is sent to (attachments of an audience to a destination, with their sync status). */
export const resource: Resource = {
  name: "audience-destinations",
  aliases: ["audience-destination", "bindings"],
  path: "audiences",
  verbs: [],
  key: "path",
  why: {
    get: "list <audienceId> shows the attachments; status <audienceId> [attachmentId] their sync state",
    create: "use attach <audienceId> --data '{...}'",
    update: "use pause|resume <audienceId> <attachmentId>, or detach and attach again",
    delete: "use detach <audienceId> <attachmentId>",
  },
  custom: {
    list: (c, a) => c.mgmt("GET", forAudience(a, use("list", "<audienceId>"))),
    // attach <audienceId> --data '{"type":"destination","destinationId":"...","config":{"list_id":"123"},"events":["audience_entered"],"sync":true}'
    // or the webhook form --data '{"type":"webhook","url":"https://...","events":["audience_entered"]}' (the secret is shown once)
    attach: (c, a) => c.mgmt("POST", forAudience(a, ATTACH), { body: readBody(a) }),
    add: (c, a) => c.mgmt("POST", forAudience(a, ATTACH), { body: readBody(a) }),
    // detach <audienceId> <attachmentId> [--remove]: --remove sends audience_exited for every current member first
    detach: (c, a) => c.mgmt("DELETE", forAttachment(a, DETACH), { query: detachQuery(a) }),
    remove: (c, a) => c.mgmt("DELETE", forAttachment(a, DETACH), { query: detachQuery(a) }),
    // status <audienceId> [attachmentId]: sync state and 30-day counters of one or of every destination
    status: (c, a) => {
      const usage = use("status", "<audienceId> [attachmentId]");
      return c.mgmt("GET", a.pos[3] ? forAttachment(a, usage) : forAudience(a, usage));
    },
    // sync <audienceId> <attachmentId>: send the current members again
    sync: (c, a) =>
      c.mgmt("POST", `${forAttachment(a, use("sync", "<audienceId> <attachmentId>"))}/sync`),
    pause: (c, a) =>
      c.mgmt("PATCH", forAttachment(a, use("pause", "<audienceId> <attachmentId>")), {
        body: { enabled: false },
      }),
    resume: (c, a) =>
      c.mgmt("PATCH", forAttachment(a, use("resume", "<audienceId> <attachmentId>")), {
        body: { enabled: true },
      }),
    test: (c, a) =>
      c.mgmt("POST", `${forAttachment(a, use("test", "<audienceId> <attachmentId>"))}/test`),
    // rotate-secret <destinationId> [--finish]: both secrets sign until --finish
    "rotate-secret": (c, a) =>
      c.mgmt(
        "POST",
        `destinations/${enc(need(a, 2, use("rotate-secret", "<destinationId> [--finish]")))}/rotate-secret`,
        { body: { finish: has(a, "--finish") } },
      ),
  },
  note:
    'list <audienceId> shows where an audience is sent; attach <audienceId> --data \'{"destinationId":"<id>","config":{"list_id":"123"}}\' attaches it to a destination that takes membership ' +
    '(or --data \'{"type":"webhook","url":"https://...","events":["audience_entered"]}\' for a signed webhook, whose secret is shown once); ' +
    "status <audienceId> [attachmentId] shows the sync state (pending, syncing, in_sync, degraded) and the 30-day counters; " +
    "sync|pause|resume|test <audienceId> <attachmentId>; detach <audienceId> <attachmentId> [--remove] (--remove empties the list at the destination first; --group for an audience evaluated per group); " +
    "rotate-secret <destinationId> [--finish] rotates a signed webhook's secret (the old one keeps signing until --finish)",
};
