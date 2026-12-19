import { has, need, str, usage } from "../args.ts";
import { onOffBody, readBody } from "../resources.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 20;

const GUEST_USE = "--guest-retention-days <1..395|default>";

/** `--guest-retention-days 90` -> 90; `default` -> null (back to the org default of 30 days). */
function guestDays(v: string): number | null {
  if (v === "default" || v === "null") return null;
  const n = Number(v);
  if (!/^\d+$/.test(v) || n < 1 || n > 395) throw usage(GUEST_USE);
  return n;
}

export const resource: Resource = {
  name: "properties",
  aliases: ["property", "props"],
  path: "properties",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  onOffFlags: { "--test-mode": "testMode" },
  update: "PUT",
  actions: { verify: ["POST", "verify"] },
  custom: {
    // the generic update plus --guest-retention-days (PF-21)
    update: (c, a) => {
      const id = need(a, 2, `bivrotha properties update <id> --data '{...}' ${GUEST_USE}`);
      const days = str(a, "--guest-retention-days");
      if (days === undefined && has(a, "--guest-retention-days")) throw usage(GUEST_USE);
      const body = {
        ...readBody(a),
        ...onOffBody(a, resource),
        ...(days !== undefined ? { guestRetentionDays: guestDays(days) } : {}),
      };
      return c.mgmt("PUT", `properties/${encodeURIComponent(id)}`, { body });
    },
  },
  note:
    "update <id> --guest-retention-days <1..395|default> keeps anonymous visitors that long after their last " +
    "event (default 30; above 30 only while the visitor's consent receipt is live)",
};
