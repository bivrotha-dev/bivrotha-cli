import { type Args, need, str, usage } from "../args.ts";
import type { Client } from "../http.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 90;

const RUNNING = ["stay", "move", "restart", "exit"];
const VERSION_USAGE = "bivrotha journeys version <id> <n>";
const DIFF_USAGE = "bivrotha journeys diff <id> <n> [--against m]";
const ACTIVATE_USAGE = "bivrotha journeys activate <id> <n> [--running stay|move|restart|exit]";

const TEMPLATE_USAGE =
  "bivrotha journeys create --name <name> --template <key> --destination <id> [--param name=value ...]";

/** `--param name=value` (repeatable): a number when the text is one, else the text. */
const templateParams = (list: string[]): Record<string, string | number> =>
  Object.fromEntries(
    list.map((kv) => {
      const i = kv.indexOf("=");
      if (i < 1) throw usage(TEMPLATE_USAGE);
      const v = kv.slice(i + 1);
      return [kv.slice(0, i), v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : v];
    }),
  );

/** AJ-60: `create --template <key> --destination <id>` builds the journey from a template (version 1 published). */
const templateBody = (a: Args): Record<string, unknown> => {
  const key = str(a, "--template");
  if (key === undefined) return {};
  const destination = str(a, "--destination");
  if (!destination) throw usage(TEMPLATE_USAGE);
  const params = templateParams(a.all.get("--param") ?? []);
  return {
    template: { key, destination, ...(Object.keys(params).length ? { params } : {}) },
  };
};

/** The `<n>` of `journeys <verb> <id> <n>`: a positive whole number. */
const versionArg = (a: Args, text: string): string => {
  const n = need(a, 3, text);
  if (!/^[1-9]\d*$/.test(n)) throw usage(text);
  return n;
};

const itemPath = (id: string, n: string, tail = "") =>
  `journeys/${encodeURIComponent(id)}/versions/${n}${tail}`;

/** version <id> <n>: one version with the definition it published. */
const version = (c: Client, a: Args) => {
  const id = need(a, 2, VERSION_USAGE);
  const q = str(a, "--case");
  return c.mgmt("GET", itemPath(id, versionArg(a, VERSION_USAGE)), q ? { query: { case: q } } : {});
};

/** diff <id> <n> [--against m]: what version n changed against m (default the one before). */
const diff = (c: Client, a: Args) => {
  const id = need(a, 2, DIFF_USAGE);
  const against = str(a, "--against");
  return c.mgmt("GET", itemPath(id, versionArg(a, DIFF_USAGE), "/diff"), {
    query: against ? { against } : {},
  });
};

/** activate <id> <n> [--running mode]: rolls back by publishing version n again as the next version. */
const activate = (c: Client, a: Args) => {
  const id = need(a, 2, ACTIVATE_USAGE);
  const running = str(a, "--running");
  if (running !== undefined && !RUNNING.includes(running)) throw usage(ACTIVATE_USAGE);
  return c.mgmt("POST", itemPath(id, versionArg(a, ACTIVATE_USAGE), "/activate"), {
    body: { orgId: c.ctx.org, ...(running ? { running } : {}) },
  });
};

export const resource: Resource = {
  name: "journeys",
  aliases: ["journey"],
  path: "journeys",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  orgBody: true,
  flagBody: templateBody,
  actions: {
    run: ["POST", ""],
    publish: ["POST", "publish"],
    status: ["POST", "status"],
    stats: ["GET", "stats"],
    versions: ["GET", "versions"],
    enrolments: ["GET", "enrolments"],
    enrol: ["POST", "enrolments"],
    unenrol: ["DELETE", "enrolments"],
    "test-send": ["POST", "test-send"],
  },
  actionBody: ["run", "publish", "status", "enrol", "test-send"],
  actionFlags: {
    status: { "--status": "status", "--on-resume": "onResume" },
    publish: { "--running": "running", "--note": "note" },
    stats: {
      "--goal": "goal",
      "--from": "from",
      "--to": "to",
      "--grain": "grain",
      "--window-secs": "windowSecs",
      "--version": "version",
    },
    versions: { "--limit": "limit", "--cursor": "cursor" },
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
  actionSwitches: {
    status: { "--enrol-existing": "enrolExisting" },
    enrol: { "--skip-holdout": "skipHoldout" },
  },
  custom: {
    // the ten templates with their default definitions (public)
    templates: (c) => c.mgmt("GET", "journeys/templates"),
    version,
    diff,
    activate,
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
    "publish also takes --running stay|move|restart|exit (what happens to the people on older " +
    "versions) and --note; versions <id> lists the versions, version <id> <n> reads one, " +
    "diff <id> <n> [--against m] compares two and activate <id> <n> [--running mode] rolls back by " +
    "publishing version n again; stats <id> takes --goal <event> --window-secs, --from, --to, " +
    "--grain hour|day|week and --version; " +
    "enrolments <id> [--status active|done] [--step s] [--holdout true|false] [--subject s] lists who is in it; " +
    "enrol <id> --subject s [--step s] [--enrol-key k] [--skip-holdout] enrols a subject in a live journey; " +
    "unenrol <id> --subject s removes the person (ends with exit reason removed); " +
    "test-send <id> --step s --subject s sends one step once to an allow-listed subject (journey settings testSubjects) " +
    "and test-send-state <id> <sendId> polls it; a person's whole history is `bivrotha profile-journeys --subject s`; " +
    "templates lists the ten journey templates with what each needs, its parameters and its default definition; " +
    "create --name n --template <key> --destination <id> [--param name=value ...] creates the journey and publishes version 1 from a template (set it live with status); " +
    "list/get take --case camel|snake|both " +
    "(camel is canonical; both is the default until 2027-12-31)",
};
