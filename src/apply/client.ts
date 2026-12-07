import { type Change, type Config, type Item, KINDS, type Kind, plan } from "./plan.ts";

export type Http = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface Api {
  base: string;
  token?: string | undefined;
  /** Org scope; sent as ?org= (data routes) and ?orgId= (mgmt routes) */
  org?: string | undefined;
  http: Http;
}

async function call(api: Api, method: string, path: string, body?: unknown): Promise<unknown> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (api.token) headers.authorization = `Bearer ${api.token}`;
  const o = api.org ? encodeURIComponent(api.org) : "";
  const q = api.org ? `${path.includes("?") ? "&" : "?"}org=${o}&orgId=${o}` : "";
  const r = await api.http(`${api.base.replace(/\/$/, "")}/api/v1/${path}${q}`, {
    method,
    headers,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!r.ok) throw new Error(`${method} ${path}: HTTP ${r.status}`);
  return r.status === 204 ? null : r.json().catch(() => null);
}

/** Schemas are keyed by event name and upserted with PUT; the rest are plain collections. */
function wire(api: Api, kind: Kind, i: Item): Item {
  if (kind === "schemas") return { ...i, eventName: i.name };
  return kind === "properties" && api.org ? { orgId: api.org, ...i } : i;
}

export async function fetchLive(api: Api, kinds: Kind[] = [...KINDS]): Promise<Config> {
  const live: Config = {};
  for (const k of kinds) {
    const j = (await call(api, "GET", k)) as unknown;
    const rows = Array.isArray(j) ? j : ((j as { items?: unknown[] })?.items ?? []);
    live[k] = (rows as Record<string, unknown>[]).map((r) => ({
      ...r,
      name: String(r.name ?? r.eventName ?? r.id),
    }));
  }
  return live;
}

export async function planAgainstLive(api: Api, desired: Config, prune: boolean) {
  const live = await fetchLive(
    api,
    KINDS.filter((k) => desired[k]),
  );
  return plan(desired, live, prune);
}

export async function applyChanges(api: Api, changes: Change[]): Promise<void> {
  for (const c of changes) {
    if (c.op === "delete" && c.kind === "schemas")
      await call(api, "DELETE", `schemas?event=${encodeURIComponent(c.name)}`);
    else if (c.op === "delete") await call(api, "DELETE", `${c.kind}/${c.id}`);
    else if (c.kind === "schemas")
      await call(api, "PUT", "schemas", wire(api, c.kind, c.desired as Item));
    else if (c.op === "create")
      await call(api, "POST", c.kind, wire(api, c.kind, c.desired as Item));
    else await call(api, "PUT", `${c.kind}/${c.id}`, c.desired);
  }
}
