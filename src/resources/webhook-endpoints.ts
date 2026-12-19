import { CliError, EXIT, str, usage } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 420;

const NAMES_USE = "bivrotha webhook-endpoints event-names --names current|legacy";

export const resource: Resource = {
  name: "webhook-endpoints",
  aliases: ["webhooks", "webhook"],
  path: "webhooks",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  orgBody: true,
  actions: { test: ["POST", "test"], deliveries: ["GET", "deliveries"] },
  custom: {
    // PUT /webhooks/event-names switches the audience event names of every endpoint of the org
    "event-names": (c, a) => {
      const names = str(a, "--names");
      if (names !== "current" && names !== "legacy") throw usage(NAMES_USE);
      if (!c.ctx.org) throw new CliError("no org selected: bivrotha use org <id>", EXIT.USAGE);
      return c.mgmt("PUT", "webhooks/event-names", { body: { orgId: c.ctx.org, names } });
    },
  },
  note:
    'create --data \'{"url":"https://example.com/h","events":["audience.entered"]}\' (the signing secret is shown once); ' +
    "test <id> sends a signed webhook.test now; deliveries <id> lists recent deliveries; " +
    "event-names --names current|legacy switches the audience event names of every endpoint. " +
    "`bivrotha webhooks event-types` lists the types; listen|verify|sign|trigger|relay stay under `webhooks`",
};
