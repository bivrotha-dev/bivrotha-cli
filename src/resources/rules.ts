import { has, str, usage } from "../args.ts";
import { readBody } from "../resources.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 290;

const WEIGHT_USE = "--shared-device-weight <0..1>";

/** `update` / `create`: the generic collection PUT plus `--shared-device-weight` (PF-22). */
const save: NonNullable<Resource["custom"]>[string] = (c, a) => {
  const w = str(a, "--shared-device-weight");
  if (w === undefined && has(a, "--shared-device-weight")) throw usage(WEIGHT_USE);
  const weight = w === undefined ? undefined : Number(w);
  if (weight !== undefined && !(w?.trim() && Number.isFinite(weight) && weight >= 0 && weight <= 1))
    throw usage(WEIGHT_USE);
  return c.mgmt("PUT", "identity/rules", {
    body: { ...readBody(a), ...(weight !== undefined ? { sharedDeviceWeight: weight } : {}) },
  });
};

export const resource: Resource = {
  name: "rules",
  aliases: ["identity-rules", "identity"],
  path: "identity/rules",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "id",
  getById: true,
  update: "PUT-collection",
  singleton: true,
  custom: { update: save, create: save },
  note:
    "get <version> reads one version; create/update save a new version " +
    "(--shared-device-weight <0..1> sets how much an anonymous event of a device that carried more than " +
    "one account counts; 1 turns the discount off; left out it keeps the active value); " +
    "delete saves the default rules as a new version (history is kept)",
};
