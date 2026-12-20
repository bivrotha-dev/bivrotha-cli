import { CliError, EXIT } from "./args.ts";
import type { Ctx } from "./ctx.ts";
import { nextStep } from "./output.ts";
import { quotaLine } from "./quota-line.ts";

export type Fetch = typeof fetch;
/** A value that is a list is repeated: `where=a&where=b`. */
type Query = Record<string, string | number | string[] | undefined>;

/** HTTP status -> stable exit code (CLI-10). */
export function exitFor(status: number): number {
  if (status === 401 || status === 403) return EXIT.AUTH;
  if (status === 404) return EXIT.NOT_FOUND;
  if (status === 400 || status === 409 || status === 422) return EXIT.INVALID;
  if (status >= 500 || status === 429) return EXIT.UNAVAILABLE;
  return EXIT.ERROR;
}

/** Pull the most useful message out of an error body: {error:{code,message,field}}, {error,message} or text. */
export function errorText(status: number, text: string): string {
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    const e = (typeof j.error === "object" && j.error ? j.error : j) as Record<string, unknown>;
    const parts = [e.code ?? j.error, e.message, e.field && `field ${e.field}`, e.detail]
      .filter((x) => typeof x === "string" && x)
      .join(": ");
    const rid = j.requestId ?? e.requestId;
    const next = nextStep(j);
    return `HTTP ${status} ${typedText(j) ?? (parts || text.slice(0, 300))}${rid ? ` (request ${rid})` : ""}${waitText(j)}${next ? `\n${next}` : ""}`;
  } catch {
    return `HTTP ${status} ${text.slice(0, 300).replace(/\s+/g, " ")}`;
  }
}

/** What the body says about trying again: how long to wait, or that a retry can work (DX-81). */
function waitText(j: Record<string, unknown>): string {
  if (typeof j.retryAfter === "number" && j.retryAfter > 0) return `; retry in ${j.retryAfter}s`;
  return j.retryable === true ? "; retryable" : "";
}

/** 402 plan_upgrade_required and the invalid_cursor field rule get a message that says what to do. */
function typedText(j: Record<string, unknown>): string | undefined {
  const quota = quotaLine(j);
  if (quota) return `quota_exceeded: ${quota}`;
  if (j.error === "plan_upgrade_required")
    return `plan_upgrade_required: ${j.featureName ?? j.feature ?? "this feature"} needs the ${j.requiredPlan ?? "a higher"} plan${j.plan ? ` (current: ${j.plan})` : ""}; upgrade under Billing`;
  const f = Array.isArray(j.fields) ? (j.fields as { rule?: string }[]) : [];
  if (f.some((x) => x?.rule === "invalid_cursor"))
    return "invalid_cursor: the cursor is unknown, expired or was made with another sort/filter; list again without --cursor (and with the same --sort)";
  return undefined;
}

/** The body's numeric retryAfter, for callers that wait and try again. */
function retryAfterOf(text: string): number | undefined {
  try {
    const j = JSON.parse(text) as Record<string, unknown>;
    return typeof j.retryAfter === "number" && j.retryAfter > 0 ? j.retryAfter : undefined;
  } catch {
    return undefined;
  }
}

const qs = (q?: Query) => {
  const e = Object.entries(q ?? {})
    .filter(([, v]) => v !== undefined && v !== "")
    .flatMap(([k, v]) => (Array.isArray(v) ? v.map((x) => [k, x] as const) : [[k, v] as const]));
  return e.length ? `?${e.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join("&")}` : "";
};

/** DX-87: what a list call accepts: the `{items, total, nextCursor}` envelope, else plain JSON. */
export const LIST_ACCEPT = "application/vnd.bivrotha.list+json, application/json;q=0.9";

export interface Client {
  ctx: Ctx;
  mgmt(
    method: string,
    path: string,
    opts?: {
      query?: Query;
      body?: unknown;
      headers?: Record<string, string>;
      /** A GET of a list: ask for the envelope (DX-87). */
      list?: boolean;
    },
  ): Promise<unknown>;
  edge(method: string, path: string, opts?: { query?: Query; body?: unknown }): Promise<unknown>;
  /** Raw fetch for streaming (events tail). */
  fetch: Fetch;
}

/** The API-Version pin of --api-version / BIVROTHA_API_VERSION, as request headers. */
export const pin = (ctx: Ctx): Record<string, string> =>
  ctx.apiVersion ? { "api-version": ctx.apiVersion } : {};

export function client(ctx: Ctx, f: Fetch = fetch): Client {
  async function go(url: string, method: string, headers: Record<string, string>, body?: unknown) {
    let r: Awaited<ReturnType<Fetch>>;
    try {
      r = await f(url, {
        method,
        headers: {
          "user-agent": "bivrotha-cli",
          ...headers,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    } catch (e) {
      throw new CliError(
        `${method} ${url}: ${e instanceof Error ? e.message : e}`,
        EXIT.UNAVAILABLE,
      );
    }
    const text = await r.text();
    if (!r.ok)
      throw new CliError(
        `${method} ${url.split("?")[0]}: ${errorText(r.status, text)}`,
        exitFor(r.status),
        retryAfterOf(text),
      );
    if (!text) return null;
    if ((r.headers.get("content-type") ?? "").includes("text/html"))
      throw new CliError(
        `${method} ${url}: got an HTML page, not JSON (wrong --api URL or unknown route)`,
        EXIT.NOT_FOUND,
      );
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return {
    ctx,
    fetch: f,
    mgmt(method, path, o = {}) {
      if (!ctx.token)
        throw new CliError(
          "not logged in: run `bivrotha login`, pass --token, or set BIVROTHA_TOKEN",
          EXIT.AUTH,
        );
      // Both org conventions (C5) until the API settles on one.
      const q: Query = {
        ...(ctx.org ? { org: ctx.org, orgId: ctx.org } : {}),
        // OP-12: the environment data space the call reads and writes (prod when absent)
        ...(ctx.envSpace && ctx.envSpace !== "prod" ? { environment: ctx.envSpace } : {}),
        ...o.query,
        ...(ctx.dryRun && method.toUpperCase() !== "GET" ? { dryRun: "1" } : {}),
      };
      return go(
        `${ctx.apiUrl}/api/v1/${path.replace(/^\//, "")}${qs(q)}`,
        method,
        {
          authorization: `Bearer ${ctx.token}`,
          ...(o.list && method.toUpperCase() === "GET" ? { accept: LIST_ACCEPT } : {}),
          ...pin(ctx),
          ...o.headers,
        },
        o.body,
      );
    },
    edge(method, path, o = {}) {
      if (!ctx.apiKey || !ctx.property)
        throw new CliError(
          "edge calls need BIVROTHA_PROPERTY_ID (or --property / --env) and BIVROTHA_API_KEY (bvk_ secret), or `bivrotha keys use <secret>`",
          EXIT.AUTH,
        );
      return go(
        `${ctx.edgeUrl}/${path.replace(/^\//, "")}${qs(o.query)}`,
        method,
        {
          "x-bivrotha-property": ctx.property,
          "x-bivrotha-secret": ctx.apiKey,
          ...pin(ctx),
          ...(ctx.test ? { "x-bivrotha-test": "1" } : {}),
        },
        o.body,
      );
    },
  };
}

/** UUIDv7 (RFC 9562): the edge rejects v4 ids (T4, P0-8). */
export function uuidv7(now = Date.now()): string {
  const b = crypto.getRandomValues(new Uint8Array(16));
  for (let i = 0; i < 6; i++) b[i] = Math.floor(now / 2 ** (8 * (5 - i))) & 0xff;
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x70;
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

/** The edge envelope (proto/bivrotha/event/v1, protojson), same shape the MCP server sends. */
export function envelope(
  name: string,
  attributes: Record<string, unknown>,
  o: {
    subject?: string;
    accountId?: string;
    purposes?: string[];
    test?: boolean;
    groupId?: string;
  } = {},
) {
  return {
    eventId: uuidv7(),
    eventName: name,
    occurredAt: new Date().toISOString(),
    subject: {
      propertyIdScoped: o.subject ?? `cli-${uuidv7()}`,
      ...(o.accountId ? { accountId: o.accountId } : {}),
    },
    purposes: o.purposes?.length ? o.purposes : ["PURPOSE_ANALYTICS"],
    attributes,
    ...(o.groupId ? { groupId: o.groupId } : {}),
    ...(o.test ? { test: true } : {}),
  };
}
