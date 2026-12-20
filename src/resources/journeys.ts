import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 90;

export const resource: Resource = {
  name: "journeys",
  aliases: ["journey"],
  path: "journeys",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  orgBody: true,
  actions: {
    run: ["POST", ""],
    publish: ["POST", "publish"],
    status: ["POST", "status"],
    stats: ["GET", "stats"],
  },
  actionBody: ["run", "publish", "status"],
  actionFlags: { status: { "--status": "status", "--on-resume": "onResume" } },
  actionSwitches: { status: { "--enrol-existing": "enrolExisting" } },
  flagQuery: { "--case": "case" },
  note:
    "update <id> is deprecated for a definition or a status (sunset 2027-12-31): " +
    "publish <id> --data '{\"definition\":{...}}' ships the next version and " +
    "status <id> --status draft|live|paused sets the status; going live takes " +
    "--enrol-existing (an audience entry on enter also enrols the members already in) and a " +
    "paused journey takes --on-resume continue|skip_missed|shift; " +
    "delete needs the journey paused first; " +
    "list/get take --case camel|snake|both " +
    "(camel is canonical; both is the default until 2027-12-31)",
};
