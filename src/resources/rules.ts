import { has, str, usage } from "../args.ts";
import { readBody } from "../resources.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 290;

const WEIGHT_USE = "--shared-device-weight <0..1>";
const CAP_USE = "--cluster-cap <2..1000|default>";

/** `update` / `create`: the generic collection PUT plus `--shared-device-weight` (PF-22). */
const save: NonNullable<Resource["custom"]>[string] = (c, a) => {
  const w = str(a, "--shared-device-weight");
  if (w === undefined && has(a, "--shared-device-weight")) throw usage(WEIGHT_USE);
  const weight = w === undefined ? undefined : Number(w);
  if (weight !== undefined && !(w?.trim() && Number.isFinite(weight) && weight >= 0 && weight <= 1))
    throw usage(WEIGHT_USE);
  // EV-80: the keys one profile may hold before it freezes; `default` clears it back to 50
  const cap = str(a, "--cluster-cap");
  if (cap === undefined && has(a, "--cluster-cap")) throw usage(CAP_USE);
  const clusterCap = cap === undefined ? undefined : cap === "default" ? null : Number(cap);
  if (
    clusterCap !== undefined &&
    clusterCap !== null &&
    !(Number.isInteger(clusterCap) && clusterCap >= 2 && clusterCap <= 1000)
  )
    throw usage(CAP_USE);
  // EV-83: the property whose own rules these are (the organization's when left out)
  const propertyId = str(a, "--property");
  return c.mgmt("PUT", "identity/rules", {
    body: {
      ...readBody(a),
      ...(weight !== undefined ? { sharedDeviceWeight: weight } : {}),
      ...(clusterCap !== undefined ? { clusterCap } : {}),
      ...(propertyId ? { propertyId } : {}),
    },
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
  // EV-83: --property <id> reads, saves or removes one property's own rules (never the default property)
  flagQuery: { "--property": "propertyId" },
  custom: { update: save, create: save },
  note:
    "get <version> reads one version; create/update save a new version " +
    "(--shared-device-weight <0..1> sets how much an anonymous event of a device that carried more than " +
    "one account counts; 1 turns the discount off; left out it keeps the active value; " +
    "--cluster-cap <2..1000|default> sets the keys one profile may hold before it freezes); " +
    "--property <id> works on one property's own rules (get shows the organization's when it has none; " +
    "delete removes the override); delete without it saves the default rules as a new version (history is kept)",
};
