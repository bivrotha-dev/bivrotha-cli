import { need } from "../args.ts";
import { readBody } from "../resources.ts";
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
  actions: { values: ["GET", "values"], value: ["GET", "values"] },
  actionFlags: {
    values: { "--subject": "subject", "--limit": "limit" },
    value: { "--subject": "subject", "--limit": "limit" },
  },
  // `put` is `update` under the name of the route's method
  custom: {
    put: (c, a) =>
      c.mgmt(
        "PUT",
        `scores/${encodeURIComponent(need(a, 2, "bivrotha scores put <name> --data '{...}'"))}`,
        {
          body: readBody(a),
        },
      ),
  },
  why: {
    create: "a score is created by `update <name>` (PUT /scores/{name}); the name is in the path",
  },
  note:
    'list shows the bands with their profile counts; update|put <name> --data \'{"terms":[..],"bands":[..],"aspect":..,"bandValues":{..}}\' creates or replaces; ' +
    "values|value <name> --subject <ref> shows the score, band and what each term contributed",
};
