import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1450;

export const resource: Resource = {
  name: "integrations",
  path: "integrations",
  verbs: [],
  key: "path",
  property: true,
  actions: { install: ["GET", "install"] },
  actionFlags: { install: { "--account": "account" } },
  why: {
    list: "the catalog is on the dashboard and in the docs; connect one with `connectors create`",
    get: "the catalog is on the dashboard and in the docs",
    create: "install <id> starts the install; the connector is created after consent",
    update: "change the connector it created with `connectors update`",
    delete: "remove the connector it created with `connectors delete`",
  },
  note:
    "install <id> --property <id> --account <shop domain> prints {authorizeUrl, expiresAt}: open the " +
    "URL in a browser as the person installing; after consent the platform sends the browser back and " +
    "the connector source and its webhooks are created (the entry's client must be set by the operator, " +
    "else 404 not_found)",
};
