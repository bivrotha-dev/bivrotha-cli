import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 480;

export const resource: Resource = {
  name: "reports",
  aliases: ["report"],
  path: "analytics/reports",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  orgBody: true,
  actionBody: ["share"],
  actions: { run: ["GET", "run"], share: ["POST", "share"], unshare: ["DELETE", "share"], shares: ["GET", "shares"] },
  actionFlags: { run: { "--format": "format" } },
  note:
    "saved analytics reports. run <id> [--format csv] runs one now and delivers nothing; " +
    "share <id> [--data '{\"expiresInDays\":7,\"passcode\":\"...\",\"frameAncestors\":[\"https://intranet.example.com\"],\"cacheTtlSeconds\":300}'] " +
    "makes a read-only link that expires (90 days by default; expiresAt gives a fixed end; frameAncestors " +
    "lets those https origins embed /shared/<token>?embed=1; a result is computed once per cacheTtlSeconds; " +
    "the token is shown once; needs data.export); unshare <id> revokes it; `shares list` shows every link of the org. " +
    "create and update take tags and schedule.attach (none|csv_link|csv); list --filter tags=growth keeps tagged reports. Bound links (MK-61): share <id> --data '{\"bind\":{\"group\":\"store-1\"},\"kMin\":10}' fixes the link to a group (an attribution report takes \"touchType\" and \"touchId\"); shares <id> lists a report's links without tokens.",
};
