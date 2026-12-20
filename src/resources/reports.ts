import { share } from "./_bound-share.ts";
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
  custom: { share: share("reports") },
  actions: { run: ["GET", "run"], unshare: ["DELETE", "share"], shares: ["GET", "shares"] },
  actionFlags: { run: { "--format": "format" } },
  note:
    "saved analytics reports. run <id> [--format csv] runs one now and delivers nothing; " +
    "share <id> [--data '{\"expiresInDays\":7,\"passcode\":\"...\",\"frameAncestors\":[\"https://intranet.example.com\"],\"cacheTtlSeconds\":300}'] " +
    "makes a read-only link that expires (90 days by default; expiresAt gives a fixed end; frameAncestors " +
    "lets those https origins embed /shared/<token>?embed=1; a result is computed once per cacheTtlSeconds; " +
    "the token is shown once; needs data.export); unshare <id> revokes it; `shares list` shows every link of the org. " +
    "create and update take tags and schedule.attach (none|csv_link|csv); list --filter tags=growth keeps tagged reports. Bound links: share <id> --bind group=store-1 --k-min 10 --expires 30d --label \"Store 1\" makes one more link fixed to that group (repeat --bind for more keys; an attribution report takes touchType and touchId, e.g. --bind touchId=srv_42) and keeps the others; shares <id> lists a report's links without tokens; unshare <id> revokes the single link.",
};
