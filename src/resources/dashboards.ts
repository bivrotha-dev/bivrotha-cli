import { share } from "./_bound-share.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 490;

export const resource: Resource = {
  name: "dashboards",
  aliases: ["dashboard"],
  path: "analytics/dashboards",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  orgBody: true,
  custom: { share: share("dashboards") },
  actions: { run: ["GET", "run"], unshare: ["DELETE", "share"], shares: ["GET", "shares"] },
  actionFlags: { run: { "--from": "from", "--to": "to", "--timezone": "timezone" } },
  note:
    'create --data \'{"name":"Growth","reportIds":["<reportId>"],"overrides":{"from":"-30d","timezone":"Europe/Oslo"}}\' groups saved reports ' +
    "(overrides replace each report's range, time zone and property; viewerCanChange lets link readers change them); " +
    "run <id> [--from d] [--to d] [--timezone=z] runs every report under them; " +
    "share <id> [--data '{\"expiresInDays\":7,\"passcode\":\"...\"}'] makes a read-only link " +
    "that expires (90 days by default; the token is shown once; needs data.export); " +
    "unshare <id> revokes it; `shares list` shows every link of the org. Bound links: share <id> --bind group=store-1 --k-min 10 --expires 30d --label \"Store 1\" makes one more link fixed to that group (repeat --bind for more keys; an attribution report takes touchType and touchId, e.g. --bind touchId=srv_42) and keeps the others; shares <id> lists a report's links without tokens; unshare <id> revokes the single link.",
};
