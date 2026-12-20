import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1452;

/** MK-23: scores defined by a formula of terms and bands (`bivrotha scores ...`). */
export const resource: Resource = {
  name: "scores",
  aliases: ["score"],
  path: "scores",
  verbs: ["list", "get", "update", "delete"],
  key: "path",
  getById: true,
  update: "PUT",
  actions: { values: ["GET", "values"] },
  actionFlags: { values: { "--subject": "subject", "--limit": "limit" } },
  why: {
    create: "a score is created by `update <name>` (PUT /scores/{name}); the name is in the path",
  },
  note:
    "list shows the bands with their profile counts; update <name> --data '{\"terms\":[..],\"bands\":[..],\"aspect\":..,\"bandValues\":{..}}' creates or replaces; " +
    "values <name> --subject <ref> shows the score, band and what each term contributed",
};
