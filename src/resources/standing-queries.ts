import { type Args, need, str, usage } from "../args.ts";
import { readBody } from "../resources.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1451;

const USE_LIST = "bivrotha standing-queries list --subject <id> [--id <query id>]";
const USE_PUT =
  "bivrotha standing-queries put <query id> --subject <id> --data '{...}' | --file f.json";
const USE_RM = "bivrotha standing-queries rm <query id> --subject <id>";

const subject = (a: Args, use: string) => {
  const s = str(a, "--subject");
  if (!s) throw usage(use);
  return s;
};

/** MK-43: a person's saved searches, which alert them to new and back-in-stock catalog items. */
export const resource: Resource = {
  name: "standing-queries",
  aliases: ["saved-searches"],
  path: "catalogs/standing-queries",
  verbs: [],
  key: "path",
  note:
    "list --subject <id> [--id <query id>]: the person's saved searches. " +
    'put <query id> --subject <id> --data \'{"query":"red coat","filters":{"brand":["Acme"]},"alerts":"daily"}\': saves one (create or replace); ' +
    "it needs a query text or a filter; alerts are instant (default), daily or never. " +
    "rm <query id> --subject <id>: removes it and the matches it had not yet sent.",
  why: {
    get: "use list --id",
    create: "use put",
    update: "use put",
    delete: "use rm",
  },
  custom: {
    list: (c, a) =>
      c.mgmt("GET", "catalogs/standing-queries", {
        query: {
          subject: subject(a, USE_LIST),
          ...(str(a, "--id") ? { id: str(a, "--id") as string } : {}),
        },
      }),
    put: (c, a) =>
      c.mgmt("PUT", "catalogs/standing-queries", {
        query: { subject: subject(a, USE_PUT), id: need(a, 2, USE_PUT) },
        body: readBody(a),
      }),
    rm: (c, a) =>
      c.mgmt("DELETE", "catalogs/standing-queries", {
        query: { subject: subject(a, USE_RM), id: need(a, 2, USE_RM) },
      }),
  },
};
