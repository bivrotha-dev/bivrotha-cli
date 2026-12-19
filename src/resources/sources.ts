import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 50;

export const resource: Resource = {
  name: "sources",
  aliases: ["source"],
  path: "sources",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PUT",
  actions: { rotate: ["POST", "rotate"], stats: ["GET", "stats"] },
  actionFlags: {
    rotate: { "--overlap-hours": "overlapHours" },
    stats: { "--days": "days", "--grain": "grain", "--group-by": "groupBy" },
  },
  note:
    "create --kind public --property <id> [--origins a.com,b.com] [--app-ids com.example.app] " +
    "[--tags a,b] makes a public source (a bvp_ key of its own for one shipped client); " +
    "stats <id> [--days n] [--grain hour|day] [--group-by eventName|reason|sdkVersion] counts every outcome; " +
    "update <id> --data '{\"silentAfterMinutes\":30}' alerts when the source goes quiet; " +
    "update <id> [--name n] [--paused[=false]] [--allowed-events a,b_*] [--allowed-ips cidr,...] " +
    "[--schema-mode off|warn|quarantine|reject|none] [--rate-per-second n|none] [--daily-budget n|none] " +
    "[--test-mode on|off] [--skew-correction on|off] sets the controls the edge enforces; " +
    "rotate --overlap-hours <n> keeps the old key valid for n hours (default 24, 0 = now); " +
    "the source `default` is each property's own public key and cannot be changed here",
};
