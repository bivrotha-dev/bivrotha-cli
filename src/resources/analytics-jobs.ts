import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 495;

export const resource: Resource = {
  name: "analytics-jobs",
  aliases: ["analytics-job"],
  path: "analytics/jobs",
  verbs: ["list", "get", "delete"],
  key: "path",
  getById: true,
  why: {
    create: "queue one with `bivrotha query json '<json>' --async`",
    update: "a job cannot be edited; delete it and queue another",
  },
  note:
    "asynchronous analytics queries (AJ-102): get <id> shows the status and, when done, the signed " +
    "resultUrl of the gzip file (valid 24 hours, no token needed); delete <id> cancels a running job " +
    "or removes a finished one. Queue one with `query json '<json>' --async [--out file.csv.gz]`",
};
