import { has, need } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1360;

const enc = encodeURIComponent;
const RUN = "bivrotha collaborations run <id> [--dry-run|--sandbox]";

/** Clean-room agreements and their runs (docs/network.md#collaborations). */
export const resource: Resource = {
  name: "collaborations",
  aliases: ["collaboration", "collabs"],
  path: "collaborations",
  verbs: ["list", "get"],
  key: "path",
  getById: true,
  why: {
    create: "propose with the dashboard or POST /api/v1/collaborations",
    update:
      "an agreement is decided, not edited: bivrotha collaborations decide <id> approved|rejected|revoked",
    delete: "revoke it: bivrotha collaborations decide <id> revoked",
  },
  custom: {
    // run <id>: a real run, which spends 1 of the agreement's 10 budget; --dry-run says what it
    // would do and writes nothing (at most 5 a day per agreement); --sandbox runs over synthetic
    // parties on any plan with collaborations, spends nothing and answers sample: true
    run: (c, a) => {
      if (has(a, "--sandbox") && has(a, "--dry-run"))
        throw new Error("--dry-run and --sandbox are exclusive: choose one");
      return c.mgmt("POST", `collaborations/${enc(need(a, 2, RUN))}/runs`, {
        ...(has(a, "--dry-run")
          ? { query: { dryRun: "1" } }
          : has(a, "--sandbox")
            ? { query: { sandbox: "1" } }
            : {}),
        body: {},
      });
    },
    runs: (c, a) =>
      c.mgmt("GET", `collaborations/${enc(need(a, 2, "bivrotha collaborations runs <id>"))}/runs`),
    decide: (c, a) =>
      c.mgmt(
        "POST",
        `collaborations/${enc(need(a, 2, "bivrotha collaborations decide <id> approved|rejected|revoked"))}/decision`,
        {
          body: {
            decision: need(a, 3, "bivrotha collaborations decide <id> approved|rejected|revoked"),
          },
        },
      ),
  },
  note:
    "list and get <id> show agreements with their budget ({limit, used, perRunCost}); " +
    "run <id> starts a run (--dry-run answers what it would do and spends nothing, --sandbox runs over synthetic parties on any plan with collaborations); " +
    "runs <id> lists the runs; decide <id> approved|rejected|revoked records this org's decision",
};
