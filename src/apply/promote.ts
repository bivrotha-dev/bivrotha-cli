import { type Api, ApiError, ctxOf } from "./client.ts";
import { FLAG_READ_ONLY } from "./kinds/_lib.ts";
import { adapter, type Item, KINDS, type Kind, rowsOf } from "./kinds.ts";
import { type Change, plan } from "./plan.ts";

/**
 * `bivrotha promote <from> <to>` (DX-66): a plan between two properties, built on the same kind
 * adapters as `plan`/`apply`. What the source property holds is read through each adapter, set down
 * on the target property, and diffed against what the target holds. Creates and updates only: the
 * target's other items are never deleted. Environment-specific fields are kept as the target has them.
 */

/** The kinds `promote` knows, in apply order: every one that belongs to a property or to the whole org. */
export const PROMOTABLE: readonly Kind[] = [
  "schemas",
  "schemaSettings",
  "audiences",
  "flags",
  "eventPolicy",
  "sdkConfig",
  "consent",
  "recommendationSlots",
  "computedTraits",
  "preferenceDefinitions",
  "identityRules",
  "journeys",
];

/** A kind the API stores once per property; the others are shared by every property of the org. */
export const propertyScoped = (k: Kind): boolean => adapter(k).property === true;

/** Fields the server sets: never copied from one property to another. */
const SERVER_FIELD =
  /^(id|org_?id|tenant_?id|property_?id|created_?at|updated_?at|created_?by|updated_?by|deleted_?at|version|etag)$/i;

export interface Kept {
  kind: string;
  name: string;
  field: string;
  /** The target's own value, which stays. */
  value: unknown;
}

export interface PromotePlan {
  changes: Change[];
  /** Environment-specific fields that were not copied. */
  kept: Kept[];
  /** Kinds that are shared by every property, so there is nothing to copy. */
  shared: Kind[];
}

const ref = (p: string): Item => ({ name: p, propertyId: p });

/** The source's item set down on the target property: server fields gone, property ids rewritten. */
function toTarget(kind: Kind, src: Item, to: string): Item {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (k === "name" || k === "propertyId" || k === "property") continue;
    if (SERVER_FIELD.test(k) || FLAG_READ_ONLY.includes(k)) continue;
    out[k] = v;
  }
  // a per-property document (event policy, SDK config...) is named by its property
  const a = adapter(kind);
  const name = a.key({ name: "\u0000", propertyId: to }) === to ? to : src.name;
  return { ...out, name, propertyId: to } as Item;
}

/**
 * What has to change on property `to` so it matches property `from`, for each of `kinds`.
 * Reads both properties through the adapters; writes nothing.
 */
export async function promotePlan(
  api: Api,
  from: string,
  to: string,
  kinds: readonly Kind[] = PROMOTABLE,
): Promise<PromotePlan> {
  const ctx = ctxOf(api);
  const changes: Change[] = [];
  const kept: Kept[] = [];
  const shared: Kind[] = [];
  for (const kind of KINDS.filter((k) => kinds.includes(k))) {
    const a = adapter(kind);
    if (!propertyScoped(kind)) {
      shared.push(kind);
      continue;
    }
    let want: Item[];
    let have: Item[];
    try {
      want = await a.list(ctx, [ref(from)]);
      have = await a.list(ctx, [ref(to)]);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404 && a.pending)
        throw new Error(`${kind}: this server does not support it yet (needs the ${a.pending})`);
      throw e;
    }
    const target = new Map(have.map((i) => [a.key(i), i]));
    const desired = want.map((src) => {
      const d = toTarget(kind, src, to);
      const mine = target.get(a.key(d));
      for (const f of a.envSpecific ?? []) {
        if (!(f in d)) continue;
        // an environment-specific field is the target's own: kept when it has one, left out otherwise
        if (mine && f in mine) {
          kept.push({ kind, name: d.name, field: f, value: mine[f] });
          d[f] = mine[f];
        } else {
          kept.push({ kind, name: d.name, field: f, value: undefined });
          delete d[f];
        }
      }
      return d;
    });
    // prune is off: items only the target has stay
    changes.push(...plan({ [kind]: desired }, { [kind]: have }, false));
  }
  return { changes, kept, shared };
}

/** The target property's environment (dev, staging, prod), or undefined when the API does not list it. */
export async function propertyEnvironment(api: Api, id: string): Promise<string | undefined> {
  const ctx = ctxOf(api);
  const row = rowsOf(await ctx.call("GET", "properties")).find((p) => String(p.id) === id);
  return typeof row?.environment === "string" ? row.environment : undefined;
}
