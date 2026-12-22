import { createHash } from "node:crypto";
import {
  APPLY_ORDER,
  type ApiRequest,
  adapter,
  type Ctx,
  type Item,
  KINDS,
  type Kind,
  rowsOf,
} from "./kinds.ts";
import { attachMeta, statedMeta, withoutMeta, writeMeta } from "./meta.ts";
import { clock, costOf, MAX_RETRIES, noteWindow, retryAfterMs, waitForRoom } from "./pacing.ts";
import {
  type Change,
  type Config,
  comparedFields,
  type DriftMarks,
  plan,
  resourceDigest,
  type State,
  summarize,
} from "./plan.ts";

export type Http = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
  /** A fetch Response has them; apply paces itself by RateLimit-Remaining and RateLimit-Reset (OP-61). */
  headers?: { get(name: string): string | null };
}>;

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
  /**
   * `apply --emergency --reason <why>` (OP-29): sent as x-config-emergency and x-config-reason on
   * every write, so a refused sensitive write is recorded as an emergency write to review instead.
   */
  emergency?: { reason: string } | undefined;
  /**
   * Sent as `x-config-apply` on every call: the write is the apply itself, so the server does not
   * mark the resource as edited outside config (DX-68). The plan digest, or the tool's name.
   */
  applyDigest?: string | undefined;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  /** The error answer, for the codes whose body says more (`batch_not_atomic` lists `routes`). */
  readonly body?: unknown;
  constructor(message: string, status: number, code?: string, body?: unknown) {
    super(message);
    this.status = status;
    if (code !== undefined) this.code = code;
    if (body !== undefined) this.body = body;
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
  if (api.applyDigest) headers["x-config-apply"] = api.applyDigest;
  if (api.emergency && method !== "GET") {
    headers["x-config-emergency"] = "true";
    headers["x-config-reason"] = api.emergency.reason;
  }
  const o = api.org ? encodeURIComponent(api.org) : "";
  const q = api.org ? `${path.includes("?") ? "&" : "?"}org=${o}&orgId=${o}` : "";
  const send = () =>
    api.http(`${api.base.replace(/\/$/, "")}/api/v1/${path}${q}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  // OP-61: wait for the window when this call (a batch costs one plus each request) would not fit
  await waitForRoom(api.http, costOf(path, body));
  let r = await send();
  noteWindow(api.http, r.headers);
  for (let n = 0; r.status === 429 && n < MAX_RETRIES; n++) {
    const wait = retryAfterMs(r.headers);
    if (wait === undefined) break;
    await clock.sleep(wait);
    r = await send();
    noteWindow(api.http, r.headers);
  }
  if (!r.ok) {
    const j = (await r.json().catch(() => null)) as {
      error?: string;
      message?: string;
      fields?: { path?: string; message?: string; rule?: string }[];
    } | null;
    const code = typeof j?.error === "string" ? j.error : undefined;
    // the fields the API names, so a rejected body says which one (the first few); else its message
    const named = Array.isArray(j?.fields)
      ? j.fields
          .slice(0, 3)
          .map((f) => `${f.path ?? "?"}: ${f.message ?? f.rule ?? "invalid"}`)
          .join("; ")
      : "";
    const why = named || (typeof j?.message === "string" ? j.message.slice(0, 200) : "");
    const msg = `${method} ${path}: HTTP ${r.status}${code ? ` ${code}` : ""}${why ? ` (${why})` : ""}`;
    throw new ApiError(msg, r.status, code, j ?? undefined);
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
      // DX-67: the labels and description the file states, read from the labels route
      await attachMeta(ctx, a, desired[k] ?? [], live[k] as Item[]);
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

/**
 * An apply that stopped partway (DX-Q6): what was written before the failure stays written, nothing
 * is rolled back. `done` are the changes that succeeded, `failed` the one that threw `cause`,
 * `pending` those after it that were not tried.
 */
export class ApplyError extends Error {
  readonly done: Change[];
  readonly failed: Change;
  readonly pending: Change[];
  constructor(cause: unknown, done: Change[], failed: Change, pending: Change[]) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "ApplyError";
    this.done = done;
    this.failed = failed;
    this.pending = pending;
  }
}

/** Creates and updates in APPLY_ORDER, then deletes in the reverse order; a stable sort keeps the plan's order within a kind. */
export function inApplyOrder(changes: Change[]): Change[] {
  const at = (c: Change) => APPLY_ORDER.indexOf(c.kind);
  const writes = changes.filter((c) => c.op !== "delete").sort((a, b) => at(a) - at(b));
  const deletes = changes.filter((c) => c.op === "delete").sort((a, b) => at(b) - at(a));
  return [...writes, ...deletes];
}

const CANNOT_ATOMIC =
  "--atomic: the API does not support atomic batches (POST /batch answers without `atomic`)";

/**
 * Applies the changes one by one in `inApplyOrder`. It is not transactional: the first error stops
 * it and is thrown as an ApplyError that says what was applied. With `atomic` all changes go in one
 * `POST /batch {atomic: true}`: all or nothing, and only for kinds whose write is one request
 * (Adapter.request); anything else stops before a write with `--atomic: cannot include <kinds>`.
 */
export async function applyChanges(
  api: Api,
  changes: Change[],
  o: { atomic?: boolean } = {},
): Promise<void> {
  const ordered = inApplyOrder(changes);
  const withDigest: Api = { ...api, applyDigest: api.applyDigest ?? "cli" };
  if (o.atomic) return applyAtomic(withDigest, ordered);
  const ctx = ctxOf(withDigest);
  let propsLoaded = false;
  for (const [i, c] of ordered.entries()) {
    try {
      const a = adapter(c.kind);
      if (c.desired && typeof c.desired.property === "string" && !c.desired.propertyId) {
        // Properties created earlier in this apply exist now.
        if (!propsLoaded || !ctx.props.has(c.desired.property)) await loadProps(ctx);
        propsLoaded = true;
      }
      const d = c.desired ? resolveItem(ctx, c.desired) : undefined;
      if (c.op === "delete") await a.remove?.(ctx, c.live ?? ({ name: c.name, id: c.id } as Item));
      else if (c.op === "create") await a.create(ctx, withoutMeta(a, d as Item));
      else
        await a.update(
          ctx,
          withoutMeta(a, d as Item),
          c.live ?? ({ name: c.name, id: c.id } as Item),
        );
      if (c.op !== "delete")
        await writeMeta(ctx, a, d as Item, c.op === "update" ? c.live : undefined);
    } catch (e) {
      throw new ApplyError(e, ordered.slice(0, i), c, ordered.slice(i + 1));
    }
  }
}

async function applyAtomic(api: Api, ordered: Change[]): Promise<void> {
  const ctx = ctxOf(api);
  if (ordered.some((c) => typeof c.desired?.property === "string")) await loadProps(ctx);
  const requests: (ApiRequest & { id: string })[] = [];
  const blocked = new Set<string>();
  for (const [i, c] of ordered.entries()) {
    const a = adapter(c.kind);
    const d = c.desired ? resolveItem(ctx, c.desired) : undefined;
    const live = c.live ?? ({ name: c.name, id: c.id } as Item);
    // labels and description are a second request
    const r = statedMeta(a, d).length ? null : a.request?.(ctx, c.op, d && withoutMeta(a, d), live);
    if (!r) blocked.add(c.kind);
    else requests.push({ ...r, id: String(i) });
  }
  if (blocked.size) throw new Error(`--atomic: cannot include ${[...blocked].join(", ")}`);
  if (!requests.length) return;
  const org = api.org ? `${encodeURIComponent(api.org)}` : "";
  const q = (p: string) => (org ? `${p}${p.includes("?") ? "&" : "?"}org=${org}&orgId=${org}` : p);
  let res: {
    atomic?: boolean;
    ok?: boolean;
    results?: { id?: string; status: number; body?: unknown }[];
  };
  try {
    res = (await call(
      api,
      "POST",
      "batch",
      {
        atomic: true,
        requests: requests.map((r) => ({
          id: r.id,
          method: r.method,
          path: q(`/${r.path}`),
          ...(r.body === undefined ? {} : { body: r.body }),
        })),
      },
      api.confirmEnv ? { "x-confirm-environment": api.confirmEnv } : undefined,
    )) as typeof res;
  } catch (e) {
    if (e instanceof ApiError && e.code === "batch_not_atomic") {
      const routes = (e.body as { routes?: { id?: string }[] } | undefined)?.routes ?? [];
      const kinds = [
        ...new Set(routes.flatMap((r) => (r.id ? [ordered[Number(r.id)]?.kind ?? ""] : []))),
      ].filter(Boolean);
      throw new Error(`--atomic: cannot include ${kinds.join(", ") || "some of the changes"}`);
    }
    throw e;
  }
  if (res?.atomic !== true) throw new Error(CANNOT_ATOMIC);
  if (res.ok) return;
  const bad = res.results?.find((r) => r.status < 200 || r.status >= 300);
  const c = ordered[Number(bad?.id)];
  const code = (bad?.body as { error?: string } | null | undefined)?.error;
  throw new Error(
    `--atomic: ${c ? `${c.kind}/${c.name}: ` : ""}HTTP ${bad?.status ?? "error"}${code ? ` ${code}` : ""}; nothing was applied`,
  );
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

/** DX-71: the tool named by a state row's `source` when it is Terraform or Pulumi, else "". */
const foreignTool = (source: string) => {
  const t = source.split(":", 1)[0]?.trim().toLowerCase();
  return t === "terraform" || t === "pulumi" ? t : "";
};

/**
 * The managed-resource rows: `state` holds the digests of what `bivrotha apply` wrote (the drift
 * check); `foreign` the rows Terraform and Pulumi registered (`kind/key` to tool). Their digests are
 * their own, so they never count as drift of a file.
 */
export async function fetchStateRows(api: Api) {
  const rows = rowsOf(await optional404(call(api, "GET", "config/state"), []));
  const state: State = new Map();
  const foreign = new Map<string, string>();
  const marks: DriftMarks = new Map();
  for (const r of rows) {
    const key = `${String(r.kind)}/${String(r.name)}`;
    const tool = foreignTool(String(r.source ?? ""));
    if (tool) foreign.set(key, tool);
    else state.set(key, String(r.digest));
    // OP-30: who edited the resource outside the file, and when (set by the server at write time)
    const by = r.driftedBy ?? r.editedBy;
    const at = r.driftedAt ?? r.editedAt;
    if (by || at) marks.set(key, { by: by ? String(by) : "", at: at ? String(at) : "" });
  }
  return { state, foreign, marks };
}

export async function fetchState(api: Api): Promise<State> {
  return (await fetchStateRows(api)).state;
}

/** One line for each item the file defines that Terraform or Pulumi manages (DX-71). */
export function foreignNotes(desired: Config, foreign: Map<string, string>): string[] {
  const out: string[] = [];
  for (const kind of KINDS)
    for (const d of desired[kind] ?? []) {
      const key = `${kind}/${adapter(kind).key(d)}`;
      const tool = foreign.get(key);
      if (tool)
        out.push(
          `${key} is managed by ${tool}: the file also defines it; apply takes it over from ${tool}, which then reports a difference`,
        );
    }
  return out;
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
  summary?: { op: string; kind: string; name: string }[];
  requestedBy?: string;
  decidedBy?: string | null;
  /** OP-29: when the request lapses, and how many of how many approvers have approved. */
  expiresAt?: string | null;
  requiredApprovals?: number;
  approvals?: number;
  emergency?: boolean;
  reviewDueAt?: string | null;
  reviewedBy?: string | null;
  /** What creating or deciding the request led to (emails sent, webhook deliveries queued). */
  notified?: { emails: number; webhooks: number };
}

/**
 * The approval for a plan digest (approved before pending). When none has that digest and `cover`
 * (the sensitive changes still to apply) is given, an approved approval whose summary lists every one
 * of them by kind, name and op is used instead (DX-Q6): the rest of a plan whose apply failed partway
 * has another digest, and is applied under the approval of the whole.
 */
export async function findApproval(
  api: Api,
  digest: string,
  cover?: { op: string; kind: string; name: string }[],
): Promise<Approval | null> {
  const rows = rowsOf(
    await optional404(call(api, "GET", `config/approvals?digest=${digest}`), []),
  ) as unknown as Approval[];
  const by = (s: string) => rows.find((r) => r.status === s);
  const exact = by("approved") ?? by("pending");
  // an expired request is told to the user (OP-29) only when no open one covers the plan
  if (exact || !cover?.length) return exact ?? by("expired") ?? null;
  const approved = rowsOf(
    await optional404(call(api, "GET", "config/approvals?status=approved"), []),
  ) as unknown as Approval[];
  return (
    approved.find((a) =>
      cover.every((c) =>
        a.summary?.some((s) => s.kind === c.kind && s.name === c.name && s.op === c.op),
      ),
    ) ??
    by("expired") ??
    null
  );
}

export const requestApproval = async (
  api: Api,
  digest: string,
  changes: Change[],
  comment = "",
  /** OP-29: hours the request stays open (1 to 720); the policy's default when absent. */
  expiresInHours?: number,
) =>
  (await call(api, "POST", "config/approvals", {
    planDigest: digest,
    summary: summarize(changes),
    comment,
    ...(expiresInHours === undefined ? {} : { expiresInHours }),
  })) as Approval;

/**
 * Asks for an approval of one resource, for a direct write that answered 409 approval_required
 * (`bivrotha approval request --kind <kind> --name <name>`, DX-91). The digest is the one the
 * dashboard uses for the same request: sha256 of the one-change summary.
 */
export const requestWriteApproval = async (
  api: Api,
  kind: string,
  name: string,
  comment = "",
  expiresInHours?: number,
) => {
  const summary = [{ op: "update", kind, name, fields: [] as string[] }];
  const planDigest = createHash("sha256").update(JSON.stringify(summary)).digest("hex");
  return (await call(api, "POST", "config/approvals", {
    planDigest,
    summary,
    comment,
    ...(expiresInHours === undefined ? {} : { expiresInHours }),
  })) as Approval;
};

export const decideApproval = async (
  api: Api,
  id: string,
  decision: "approve" | "reject" | "review",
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
    /** An apply that stopped partway: `changes` and `desired` hold only what succeeded (DX-Q6). */
    partial?: boolean | undefined;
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
      ...(o.partial ? { partial: true } : {}),
    }),
    null,
  );
}

export { flagBody } from "./kinds.ts";
