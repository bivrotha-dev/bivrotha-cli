import { createHash } from "node:crypto";
import { adapter, type Ctx, type Item, KINDS, type Kind, rowsOf } from "./kinds.ts";
import {
  type Change,
  type Config,
  comparedFields,
  plan,
  resourceDigest,
  type State,
  summarize,
} from "./plan.ts";

export type Http = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface Api {
  base: string;
  token?: string | undefined;
  /** Org scope; sent as ?org= (data routes) and ?orgId= (mgmt routes) */
  org?: string | undefined;
  /** Sends `x-confirm-environment: prod` so flag changes to prod properties are accepted. */
  confirmProd?: boolean | undefined;
  http: Http;
  /** x-confirm-environment for writes to prod properties (flags). */
  confirmEnv?: string | undefined;
  /** `--purge-preferences`: a removed or narrowed preference key may delete stored values (PF-79). */
  purgePreferences?: boolean | undefined;
  /** Approved approval sent as x-config-approval: the server gates sensitive writes on it (CFG-8). */
  approvalId?: string | undefined;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(message: string, status: number, code?: string) {
    super(message);
    this.status = status;
    if (code !== undefined) this.code = code;
  }
}

export async function call(
  api: Api,
  method: string,
  path: string,
  body?: unknown,
  extra?: Record<string, string>,
): Promise<unknown> {
  const headers: Record<string, string> = { "content-type": "application/json", ...extra };
  if (api.token) headers.authorization = `Bearer ${api.token}`;
  if (api.confirmProd) headers["x-confirm-environment"] = "prod";
  if (api.approvalId) headers["x-config-approval"] = api.approvalId;
  const o = api.org ? encodeURIComponent(api.org) : "";
  const q = api.org ? `${path.includes("?") ? "&" : "?"}org=${o}&orgId=${o}` : "";
  const r = await api.http(`${api.base.replace(/\/$/, "")}/api/v1/${path}${q}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!r.ok) {
    const j = (await r.json().catch(() => null)) as { error?: string } | null;
    const code = typeof j?.error === "string" ? j.error : undefined;
    const msg = `${method} ${path}: HTTP ${r.status}${code ? ` ${code}` : ""}`;
    throw new ApiError(msg, r.status, code);
  }
  return r.status === 204 ? null : r.json().catch(() => null);
}

export const ctxOf = (api: Api, props = new Map<string, string>()): Ctx => ({
  call: (m, p, b, h) => call(api, m, p, b, h),
  org: api.org,
  props,
  confirmEnv: api.confirmEnv,
  purgePreferences: api.purgePreferences,
});

async function loadProps(ctx: Ctx) {
  ctx.props.clear();
  // A property is referenced by uuid, by name (where the API has one) or by any of its verified domains.
  for (const p of rowsOf(await ctx.call("GET", "properties"))) {
    if (!p.id) continue;
    const refs = [p.name, ...(Array.isArray(p.domains) ? p.domains : [])];
    for (const r of refs) if (typeof r === "string" && r) ctx.props.set(r, String(p.id));
  }
}

const needsProps = (cfg: Config) =>
  Object.values(cfg).some((items) => items?.some((i) => typeof i.property === "string"));

/** Sets propertyId from a `property:` name when that property exists (else leaves the ref for apply time). */
function resolveItem(ctx: Ctx, i: Item): Item {
  const ref = i.property;
  if (typeof ref !== "string" || i.propertyId) return i;
  const id = /^[0-9a-f-]{36}$/i.test(ref) ? ref : ctx.props.get(ref);
  return id ? { ...i, propertyId: id } : i;
}
const resolveAll = (ctx: Ctx, cfg: Config): Config =>
  Object.fromEntries(
    Object.entries(cfg).map(([k, items]) => [k, items?.map((i) => resolveItem(ctx, i))]),
  ) as Config;

export async function fetchLive(
  api: Api,
  kinds: Kind[] = [...KINDS],
  desired: Config = {},
  ctx = ctxOf(api),
): Promise<Config> {
  const live: Config = {};
  for (const k of kinds) {
    const a = adapter(k);
    try {
      live[k] = await a.list(ctx, desired[k] ?? []);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404 && a.pending)
        throw new Error(`${k}: this server does not support it yet (needs the ${a.pending})`);
      throw e;
    }
  }
  return live;
}

/** Plans desired against live; `state` (from fetchState) marks drift. Returns the resolved desired config too. */
export async function planWithState(api: Api, desired0: Config, prune: boolean, state?: State) {
  const ctx = ctxOf(api);
  if (needsProps(desired0)) await loadProps(ctx);
  const desired = resolveAll(ctx, desired0);
  const live = await fetchLive(
    api,
    KINDS.filter((k) => desired[k]),
    desired,
    ctx,
  );
  return { changes: plan(desired, live, prune, state), desired, live };
}

/**
 * What the changes would do beyond the diff, one line per change whose kind can tell
 * (Adapter.note). Read-only calls; a kind that cannot answer says nothing.
 */
export async function planNotes(api: Api, changes: Change[]): Promise<string[]> {
  const ctx = ctxOf(api);
  const out: string[] = [];
  for (const c of changes) {
    const a = adapter(c.kind);
    if (c.op === "delete" || !c.desired || !a.note) continue;
    const n = await a.note(ctx, c.desired).catch(() => null);
    if (n) out.push(`${c.kind}/${c.name}: ${n}`);
  }
  return out;
}

export async function planAgainstLive(api: Api, desired: Config, prune: boolean, state?: State) {
  return (await planWithState(api, desired, prune, state)).changes;
}

export async function applyChanges(api: Api, changes: Change[]): Promise<void> {
  const ctx = ctxOf(api);
  let propsLoaded = false;
  for (const c of changes) {
    const a = adapter(c.kind);
    if (c.desired && typeof c.desired.property === "string" && !c.desired.propertyId) {
      // Properties created earlier in this apply exist now.
      if (!propsLoaded || !ctx.props.has(c.desired.property)) await loadProps(ctx);
      propsLoaded = true;
    }
    const d = c.desired ? resolveItem(ctx, c.desired) : undefined;
    if (c.op === "delete") await a.remove?.(ctx, c.live ?? ({ name: c.name, id: c.id } as Item));
    else if (c.op === "create") await a.create(ctx, d as Item);
    else await a.update(ctx, d as Item, c.live ?? ({ name: c.name, id: c.id } as Item));
  }
}

// --- state and approvals (CFG-5, CFG-8) ---

const optional404 = async <T>(p: Promise<T>, fallback: T): Promise<T> => {
  try {
    return await p;
  } catch (e) {
    // Older servers have no config routes: run without state or approvals.
    if (e instanceof ApiError && e.status === 404) return fallback;
    throw e;
  }
};

export async function fetchState(api: Api): Promise<State> {
  const rows = rowsOf(await optional404(call(api, "GET", "config/state"), []));
  return new Map(rows.map((r) => [`${String(r.kind)}/${String(r.name)}`, String(r.digest)]));
}

export interface Policy {
  requireApproval: boolean;
  sensitiveKinds: string[];
}
export async function fetchPolicy(api: Api): Promise<Policy> {
  const p = (await optional404(call(api, "GET", "config/policy"), null)) as Partial<Policy> | null;
  return {
    requireApproval: p?.requireApproval === true,
    sensitiveKinds: Array.isArray(p?.sensitiveKinds) ? p.sensitiveKinds : [],
  };
}

/** Mirrors the server's sensitiveChanges (app/src/domain/config). */
export function sensitive(policy: Policy, changes: Change[]) {
  return summarize(changes).filter((c) =>
    policy.sensitiveKinds.some((s) => {
      const [k, f] = s.split(".", 2);
      return k === c.kind && (!f || c.op !== "update" || c.fields.includes(f));
    }),
  );
}

export interface Approval {
  id: string;
  status: string;
  planDigest: string;
  requestedBy?: string;
  decidedBy?: string | null;
}

export async function findApproval(api: Api, digest: string): Promise<Approval | null> {
  const rows = rowsOf(
    await optional404(call(api, "GET", `config/approvals?digest=${digest}`), []),
  ) as unknown as Approval[];
  const by = (s: string) => rows.find((r) => r.status === s);
  return by("approved") ?? by("pending") ?? null;
}

export const requestApproval = async (api: Api, digest: string, changes: Change[], comment = "") =>
  (await call(api, "POST", "config/approvals", {
    planDigest: digest,
    summary: summarize(changes),
    comment,
  })) as Approval;

/**
 * Asks for an approval of one resource, for a direct write that answered 409 approval_required
 * (`bivrotha approval request --kind <kind> --name <name>`, DX-91). The digest is the one the
 * dashboard uses for the same request: sha256 of the one-change summary.
 */
export const requestWriteApproval = async (api: Api, kind: string, name: string, comment = "") => {
  const summary = [{ op: "update", kind, name, fields: [] as string[] }];
  const planDigest = createHash("sha256").update(JSON.stringify(summary)).digest("hex");
  return (await call(api, "POST", "config/approvals", {
    planDigest,
    summary,
    comment,
  })) as Approval;
};

export const decideApproval = async (
  api: Api,
  id: string,
  decision: "approve" | "reject",
  comment = "",
) =>
  (await call(api, "POST", `config/approvals/${encodeURIComponent(id)}`, {
    decision,
    comment,
  })) as Approval;

/** After an apply: digest of every managed resource as written, so the next plan can tell dashboard edits apart. */
export async function recordState(
  api: Api,
  o: {
    desired: Config;
    changes: Change[];
    source: string;
    planDigest: string;
    approvalId?: string | undefined;
    locked: boolean;
  },
) {
  const ctx = ctxOf(api);
  if (needsProps(o.desired)) await loadProps(ctx); // properties created by this apply now have ids
  const resources: { kind: string; name: string; digest: string }[] = [];
  for (const kind of KINDS) {
    const a = adapter(kind);
    for (const d of o.desired[kind] ?? []) {
      const v = a.view?.(d) ?? d;
      resources.push({
        kind,
        name: a.key(resolveItem(ctx, d)),
        digest: resourceDigest(kind, comparedFields(kind, d), v),
      });
    }
  }
  const released = o.changes
    .filter((c) => c.op === "delete")
    .map((c) => ({
      kind: c.kind,
      name: adapter(c.kind).key(c.live ?? ({ name: c.name } as Item)),
    }));
  return optional404(
    call(api, "PUT", "config/state", {
      source: o.source,
      planDigest: o.planDigest,
      ...(o.approvalId ? { approvalId: o.approvalId } : {}),
      changes: summarize(o.changes),
      resources,
      released,
      locked: o.locked,
    }),
    null,
  );
}

export { flagBody } from "./kinds.ts";
