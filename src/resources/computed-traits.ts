import { usage } from "../args.ts";
import { readBody } from "../resources.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 230;

export const resource: Resource = {
  name: "computed-traits",
  aliases: ["computed-trait", "traits"],
  path: "computed-traits",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "name",
  // GET computed-traits/<name>: the trait with its build state (PF-85)
  getById: true,
  create: "PUT",
  update: "PUT-collection",
  custom: {
    // PF-86: tries a definition on the stored events, writes nothing
    preview: (c, a) => {
      const body = readBody(a);
      if (!body.definition && !body.name) throw usage(USE_PREVIEW);
      const subjects = a.all.get("--subject");
      return c.mgmt("POST", "computed-traits/preview", {
        body: {
          // a file may hold the definition itself or the whole request ({definition, subjects, sample})
          definition: body.definition ?? body,
          ...(subjects?.length ? { subjects } : body.subjects ? { subjects: body.subjects } : {}),
          ...(body.sample !== undefined ? { sample: body.sample } : {}),
        },
      });
    },
  },
  note:
    "create/update upsert by name: " +
    '--data \'{"event":..,"agg":"count","windowDays":30}\'. get <name> shows status (pending, ' +
    "backfilling, ready), backfill progress and coverage. preview --file trait.json " +
    "[--subject <id>]... tries a definition on stored events without saving it",
};

const USE_PREVIEW =
  "bivrotha computed-traits preview --file trait.json [--subject <id>]...";
