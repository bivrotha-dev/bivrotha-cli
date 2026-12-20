import { str, usage } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 220;

export const resource: Resource = {
  name: "catalog-feeds",
  aliases: ["feeds", "feed"],
  path: "catalogs/feeds",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "id",
  update: "PATCH",
  actions: {
    run: ["POST", "run"],
    runs: ["GET", "runs"],
    "rotate-token": ["POST", "rotate-token"],
  },
  actionFlags: { run: { "--full": "full" } },
  // run --force applies a run the delete guard paused (the API reads force=1)
  switchQuery: { "--force": "force" },
  custom: {
    // the rows a run rejected: JSON pages, or the whole list as CSV for `> rejects.csv`
    rejects: async (c, a) => {
      const runId = a.pos[2];
      if (!runId) throw usage("bivrotha catalog-feeds rejects <run id> [--format json|csv]");
      return c.mgmt("GET", "catalogs/feeds/runs/rejects", {
        query: { runId, ...(str(a, "--format") ? { format: str(a, "--format") as string } : {}) },
      });
    },
  },
  note:
    'create --data \'{"catalog":..,"url":"https://..","format":"csv"}\' (optional: "headers":{"Authorization":"Bearer .."}, ' +
    '"layout":"index", "alertAfterFailures":3, "maxDeleteShare":0.5); run <id> [--full true] [--force] pulls now ' +
    "(--full leaves {lastRunAt} in a delta url empty and skips the ETag check; --force applies a run the delete guard " +
    "paused and clears the pause); runs <id> lists the run history; rejects <run id> [--format csv] prints the rows a " +
    "run rejected; update <id> changes the feed in place (id and hookToken stay; catalog cannot change; " +
    "--data '{\"paused\":false}' resumes a paused feed); rotate-token <id> issues a new hookToken",
};
