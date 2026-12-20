/**
 * The resource kinds of the config file (CFG-1). Each kind is one file in kinds/<kind>.ts exporting
 * `kind` (its adapter), `order` (its place in the apply order) and `schema` (its JSON Schema);
 * kinds/index.generated.ts lists them (scripts/gen-index.mjs), so adding a kind edits no shared file.
 */
import type { Adapter, Ctx, Item } from "./kinds/_lib.ts";
import { META } from "./kinds/_meta.ts";
import { adapters as declared } from "./kinds/index.generated.ts";

/** The adapters, with the labels route (`metaKind`) of the kinds that keep labels (kinds/_meta.ts) merged in. */
const generated = Object.fromEntries(
  Object.entries(declared).map(([k, a]) => [k, META[k] ? { ...a, ...META[k] } : a]),
) as unknown as typeof declared;

export {
  type Adapter,
  type ApiRequest,
  type Call,
  type Ctx,
  consentRegions,
  EXPORT_DESIGN,
  eventPolicyView,
  flagBody,
  flagGuardrailError,
  type Item,
  pid,
  rowsOf,
  schemaSettingsView,
  stable,
  traitBody,
} from "./kinds/_lib.ts";

/** A kind may declare fewer parameters than the Adapter interface passes; callers use the interface's. */
type Callable<K> = Omit<K, "list" | "update"> & {
  list(ctx: Ctx, desired?: Item[]): Promise<Item[]>;
  update(ctx: Ctx, d: Item, live?: Item): Promise<void>;
};
export const adapters = generated as {
  [K in keyof typeof generated]: Callable<(typeof generated)[K]>;
};

/** Apply order: properties first (others reference them), handoff last. */
export const KINDS = Object.keys(adapters) as Kind[];
export type Kind = keyof typeof adapters;
export const adapter = (k: Kind): Adapter => adapters[k];

/**
 * The order apply writes in (DX-69): creates and updates in this order, then deletes in the reverse
 * order, so something is never written before what it refers to or deleted while something refers to
 * it. It is the kinds in `order` (kinds/<kind>.ts); an adapter's `after` names kinds that must come
 * earlier, which kinds.test.ts checks. Properties first, handoff and the per-property documents last.
 */
export const APPLY_ORDER: Kind[] = [...KINDS];
