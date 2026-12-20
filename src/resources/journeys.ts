import { need } from "../args.ts";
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
    enrolments: ["GET", "enrolments"],
    enrol: ["POST", "enrolments"],
    unenrol: ["DELETE", "enrolments"],
    "test-send": ["POST", "test-send"],
  },
  actionBody: ["run", "publish", "status", "enrol", "test-send"],
  actionFlags: {
    status: { "--status": "status", "--on-resume": "onResume" },
    enrolments: {
      "--status": "status",
      "--step": "step",
      "--holdout": "holdout",
      "--subject": "subject",
      "--limit": "limit",
      "--cursor": "cursor",
    },
    enrol: { "--subject": "subject", "--step": "step", "--enrol-key": "enrolKey" },
    unenrol: { "--subject": "subject" },
    "test-send": { "--step": "step", "--subject": "subject" },
  },
  actionSwitches: { status: { "--enrol-existing": "enrolExisting" }, enrol: { "--skip-holdout": "skipHoldout" } },
  custom: {
    "test-send-state": (c, a) =>
      c.mgmt(
        "GET",
        `journeys/${encodeURIComponent(need(a, 2, "bivrotha journeys test-send-state <journey id> <send id>"))}/test-send/${encodeURIComponent(need(a, 3, "bivrotha journeys test-send-state <journey id> <send id>"))}`,
      ),
  },
  flagQuery: { "--case": "case" },
  note:
    "update <id> is deprecated for a definition or a status (sunset 2027-12-31): " +
    "publish <id> --data '{\"definition\":{...}}' ships the next version and " +
    "status <id> --status draft|live|paused sets the status; going live takes " +
    "--enrol-existing (an audience entry on enter also enrols the members already in) and a " +
    "paused journey takes --on-resume continue|skip_missed|shift; " +
    "delete needs the journey paused first; " +
    "enrolments <id> [--status active|done] [--step s] [--holdout true|false] [--subject s] lists who is in it; " +
    "enrol <id> --subject s [--step s] [--enrol-key k] [--skip-holdout] enrols a subject in a live journey; " +
    "unenrol <id> --subject s removes the person (ends with exit reason removed); " +
    "test-send <id> --step s --subject s sends one step once to an allow-listed subject (journey settings testSubjects) " +
    "and test-send-state <id> <sendId> polls it; a person's whole history is `bivrotha profile-journeys --subject s`; " +
    "list/get take --case camel|snake|both " +
    "(camel is canonical; both is the default until 2027-12-31)",
};
