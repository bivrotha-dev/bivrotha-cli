/**
 * Kinds whose live item can be renamed in place (`renamedFrom`): the adapter's update is one
 * PUT or PATCH addressed by the item's id, its body carries `name`, and the management OpenAPI
 * says that operation takes `name`. rename.test.ts derives the same set from the adapters and
 * sdk/openapi/management.json and fails when this list and the derivation differ, so a new kind
 * is refused until the test shows it can be renamed.
 */
export const RENAMEABLE: ReadonlySet<string> = new Set([
  "properties",
  "sources",
  "destinations",
  "audiences",
  "transformations",
  "experiments",
  "monitors",
  "reports",
  "dashboards",
  "warehouseModels",
  "logDrains",
  "propertyGroups",
]);

/** The message of a `renamedFrom` on a kind that cannot be renamed. */
export const renameRefused = (kind: string, name: string): string =>
  `${kind}/${name}: renamedFrom is not supported for ${kind}: its API cannot rename an item in place (it is addressed by name, or its update does not take a name). Create the new item and remove the old one with --prune. Renameable kinds: ${[...RENAMEABLE].join(", ")}`;
