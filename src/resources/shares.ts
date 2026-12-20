import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 495;

export const resource: Resource = {
  name: "shares",
  aliases: ["share", "public-links"],
  path: "analytics/shares",
  verbs: ["list"],
  key: "path",
  custom: {
    // CS-74: DELETE /analytics/shares revokes every public link of the org in one call.
    "revoke-all": (c) =>
      c.mgmt("DELETE", "analytics/shares", { query: c.ctx.org ? { orgId: c.ctx.org } : {} }),
  },
  why: {
    get: "a link is named by its report or dashboard: use `reports get <id>` or `dashboards get <id>`",
    create: "make a link with `reports share <id>` or `dashboards share <id>`",
    update: "links are not edited: `reports share <id>` replaces the link",
    delete:
      "revoke one with `reports unshare <id>` or `dashboards unshare <id>`, all with `revoke-all`",
  },
  note:
    "list shows every public report and dashboard link (who made it, when, expiry, passcode; " +
    "tokens are not kept); revoke-all revokes them all. Make one with `reports share <id> --data " +
    '\'{"expiresInDays":7,"passcode":"..."}\'',
};
