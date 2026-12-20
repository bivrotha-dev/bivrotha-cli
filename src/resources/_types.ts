import type { Args } from "../args.ts";
import type { Client } from "../http.ts";

export type Verb = "list" | "get" | "create" | "update" | "delete";

/**
 * One row per management resource (CLI-4): one file per resource in resources/<name>.ts exporting
 * `resource` (and `order`), listed in resources/index.generated.ts by scripts/gen-index.mjs. `key` is how a single item is addressed:
 * "path" -> /{path}/{id}; any other string -> /{path}?{key}={id} (collection-style routes).
 * Verbs without a route are left out, and `get` falls back to list + filter when there is no item route.
 */
export interface Resource {
  name: string;
  aliases?: string[];
  path: string;
  verbs: Verb[];
  key: string;
  /** Item route exists for GET. */
  getById?: boolean;
  update?: "PUT" | "PATCH" | "PUT-collection";
  /** Send ?propertyId= from --property / --env. */
  property?: boolean;
  /** Extra verbs: name -> [method, subpath] relative to the item. */
  actions?: Record<string, [string, string]>;
  /** Per action: --flag -> query parameter it is sent as (body field for `actionBody`). */
  actionFlags?: Record<string, Record<string, string>>;
  /** Bodies of create/update carry the context org as orgId. */
  orgBody?: boolean;
  /** Per `actionBody` action: boolean --switch -> body field set to true when it is given. */
  actionSwitches?: Record<string, Record<string, string>>;
  /** Actions that send a JSON body: orgId plus --data/--file plus their actionFlags. */
  actionBody?: string[];
  /** `get <id>` sends ?{key}=<id> to the collection route (no item route, no list filter). */
  getQuery?: boolean;
  /** `create` method when the collection upserts with PUT instead of POST. */
  create?: "PUT";
  /** --flag -> query parameter sent on every verb (and into the body of bulk writes). */
  flagQuery?: Record<string, string>;
  /** --switch (no value) -> query parameter sent as 1 on every verb, like flagQuery. */
  switchQuery?: Record<string, string>;
  /** Bulk route: writes send {...flagQuery, [bulk]: [body]}, delete sends {..., ids: [id]}. */
  bulk?: string;
  /** One object per org/property: `get` reads it (same as list) and `create` writes it (same as update). */
  singleton?: boolean;
  /** `delete <id>` on a resource with no DELETE route: the PUT that restores the defaults. */
  deleteAs?: (
    id: string,
    org?: string,
  ) => { query?: Record<string, string>; body: Record<string, unknown> };
  /** `update`: --flag on|off -> body field set to true|false (for example --test-mode -> testMode). */
  onOffFlags?: Record<string, string>;
  /** `create`/`update`: body fields built from this resource's own flags, merged over --data. */
  flagBody?: (a: Args) => Record<string, unknown>;
  /** Verbs the generic router cannot express (a body built from flags, a route under another path). */
  custom?: Record<string, (c: Client, a: Args) => Promise<unknown>>;
  /** Why each verb that is left out does not apply; shown in help and in the "no verb" error. */
  why?: Partial<Record<Verb, string>>;
  note?: string;
}
