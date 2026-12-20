import { readFileSync } from "node:fs";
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

const ATTRS_USE = "--interest-attributes <json | @file.json | default>";

/** `--interest-attributes @attrs.json` (a JSON list); `default` hands the property back to the org's list (null). */
export function interestAttributes(v: string): unknown[] | null {
  if (v === "default" || v === "inherit" || v === "null") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(v.startsWith("@") ? readFileSync(v.slice(1), "utf8") : v);
  } catch {
    throw usage(ATTRS_USE);
  }
  if (!Array.isArray(parsed)) throw usage(ATTRS_USE);
  return parsed;
}

export const resource: Resource = {
  name: "properties",
  aliases: ["property", "props"],
  path: "properties",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  onOffFlags: { "--test-mode": "testMode" },
  switchQuery: { "--deleted": "deleted" },
  update: "PUT",
  actions: {
    verify: ["POST", "verify"],
    // OP-20: bring a deleted property back within its 30 days
    restore: ["POST", "restore"],
    "deletion-record": ["GET", "deletion-record"],
  },
  custom: {
    // OP-18: remove the data of a non-production property (--data with confirm, dryRun)
    reset: (c, a) => {
      const id = need(a, 2, `bivrotha properties reset <id> --data '{"confirm":"<name>"}'`);
      return c.mgmt("POST", `properties/${encodeURIComponent(id)}/reset`, { body: readBody(a) });
    },
    // OP-18: synthetic people and history (--data with profiles, days, seed; all optional)
    seed: (c, a) => {
      const id = need(a, 2, `bivrotha properties seed <id> [--data '{"profiles":5000}']`);
      const body = has(a, "--data", "--file") ? readBody(a) : {};
      return c.mgmt("POST", `properties/${encodeURIComponent(id)}/seed`, {
        body: { vocabulary: "v1", ...body },
      });
    },
    // OP-21: move to another org (the target's owner accepts); dry run by default is not assumed
    move: (c, a) => {
      const U =
        "bivrotha properties move <id> --to <org id> [--dry-run] [--accept] [--replay [--delete-source]]";
      const id = need(a, 2, U);
      const to = str(a, "--to");
      if (!to) throw usage(U);
      return c.mgmt("POST", `properties/${encodeURIComponent(id)}/move`, {
        body: {
          toOrgId: to,
          ...(has(a, "--dry-run") ? { dryRun: true } : {}),
          ...(has(a, "--accept") ? { accept: true } : {}),
          ...(has(a, "--replay") ? { history: "replay" } : {}),
          ...(has(a, "--delete-source") ? { deleteSource: true } : {}),
        },
      });
    },
    // OP-16: a new property with this one's settings (keys, domains and the public key are not copied)
    clone: (c, a) => {
      const U =
        "bivrotha properties clone <id> --environment dev|staging|prod [--name <name>] [--include flags,sdkConfig,eventPolicy,consent,network]";
      const id = need(a, 2, U);
      const environment = str(a, "--environment");
      if (!environment || !["dev", "staging", "prod"].includes(environment)) throw usage(U);
      const name = str(a, "--name");
      const include = str(a, "--include")
        ?.split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      return c.mgmt("POST", `properties/${encodeURIComponent(id)}/clone`, {
        body: {
          environment,
          ...(name ? { name } : {}),
          ...(include?.length ? { include } : {}),
        },
      });
    },
    // OP-Q9: move the data to another region's cell (--to <region>), or read the latest move
    "region-move": (c, a) => {
      const id = need(
        a,
        2,
        "bivrotha properties region-move <id> [--to <region> [--window <iso time>]]",
      );
      const path = `properties/${encodeURIComponent(id)}/region-move`;
      const to = str(a, "--to");
      if (!to) return c.mgmt("GET", path);
      const from = str(a, "--window");
      return c.mgmt("POST", path, {
        body: { toRegion: to, ...(from ? { window: { from } } : {}) },
      });
    },
    // the state of the latest reset or seed job
    job: (c, a) => {
      const id = need(a, 2, "bivrotha properties job <id> reset|seed");
      const kind = need(a, 3, "bivrotha properties job <id> reset|seed");
      if (kind !== "reset" && kind !== "seed")
        throw usage("bivrotha properties job <id> reset|seed");
      return c.mgmt("GET", `properties/${encodeURIComponent(id)}/${kind}`);
    },
    // OP-20: deletes for 30 days; --purge removes the data at once (owners)
    delete: (c, a) => {
      const id = need(a, 2, "bivrotha properties delete <id> [--purge]");
      const purge = has(a, "--purge");
      return c.mgmt("DELETE", `properties/${encodeURIComponent(id)}`, {
        ...(purge ? { query: { purge: "now" }, headers: { "x-confirm-purge": id } } : {}),
      });
    },
    // the generic update plus --guest-retention-days (PF-21)
    update: (c, a) => {
      const id = need(
        a,
        2,
        `bivrotha properties update <id> --data '{...}' ${GUEST_USE} ${ATTRS_USE}`,
      );
      const days = str(a, "--guest-retention-days");
      if (days === undefined && has(a, "--guest-retention-days")) throw usage(GUEST_USE);
      const attrs = str(a, "--interest-attributes");
      if (attrs === undefined && has(a, "--interest-attributes")) throw usage(ATTRS_USE);
      const body = {
        ...readBody(a),
        ...onOffBody(a, resource),
        ...(days !== undefined ? { guestRetentionDays: guestDays(days) } : {}),
        ...(attrs !== undefined ? { interestAttributes: interestAttributes(attrs) } : {}),
      };
      // OP-17: a change of environment or test mode names its new value in x-confirm-environment
      const confirm = str(a, "--confirm-env");
      return c.mgmt("PUT", `properties/${encodeURIComponent(id)}`, {
        body,
        ...(confirm ? { headers: { "x-confirm-environment": confirm } } : {}),
      });
    },
  },
  note:
    "delete keeps the property 30 days (restore <id> brings it back; list --deleted shows them); " +
    "delete <id> --purge removes the data at once (owners); deletion-record <id> reads the signed record of a purged one; " +
    "clone <id> --environment staging makes a new property with this one's flags, SDK config, event policy, consent settings and network controls (--include picks some; keys, domains and the public key are not copied); " +
    'update <id> --data \'{"environment":"dev"}\' --confirm-env dev confirms a change of environment or test mode (test or live for test mode alone); ' +
    "move <id> --to <org> asks to move it to another org (--dry-run shows what moves; the target's owner runs `moves accept <id>`); " +
    "region-move <id> --to eu moves its data to another region's cell (no --to shows the status); " +
    'reset <id> --data \'{"confirm":"<name>"}\' and seed <id> work on non-production properties only (job <id> reset|seed shows progress). ' +
    "update <id> --guest-retention-days <1..395|default> keeps anonymous visitors that long after their last " +
    "event (default 30; above 30 only while the visitor's consent receipt is live); " +
    "update <id> --interest-attributes @file.json sets the event attributes that become this property's private interests " +
    "([{attribute, kind?, bands?, weight?}], at most 12; `default` follows the org's list from `interests settings`)",
};
