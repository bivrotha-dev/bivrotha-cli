import { API_NAMES } from "../api-names.generated.ts";
import { CliError, EXIT, has, need, str } from "../args.ts";
import type { Command } from "../command.ts";
import { client, errorText, exitFor, pin } from "../http.ts";
import { readBody } from "../resources.ts";
import type { Env } from "./env.ts";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

/** Splits "/keys?propertyId=p" into the path and its query (the client adds org itself). */
export function splitPath(raw: string): { path: string; query: Record<string, string> } {
  const [path = "", qs = ""] = raw.split("?", 2);
  if (!path.startsWith("/")) throw new CliError(`path must start with / (got ${raw})`, EXIT.USAGE);
  const query: Record<string, string> = {};
  new URLSearchParams(qs).forEach((v, k) => {
    query[k] = v;
  });
  return { path, query };
}

/**
 * DX-84: a call by name. `sources.stats` (the `x-sdk-name` of the OpenAPI document) or an
 * operationId stands for a method and a path; `key=value` words fill the path's `{key}` parameters
 * and send any other key as a query parameter: `bivrotha api sources.stats id=<uuid>`.
 */
export function byName(
  name: string,
  words: string[],
): { method: string; path: string; query: Record<string, string> } | undefined {
  if (!Object.hasOwn(API_NAMES, name)) return undefined;
  const [method, template] = API_NAMES[name] as readonly [string, string];
  const given = new Map<string, string>();
  for (const w of words) {
    const at = w.indexOf("=");
    if (at <= 0)
      throw new CliError(`${w}: give path and query parameters as key=value`, EXIT.USAGE);
    given.set(w.slice(0, at), w.slice(at + 1));
  }
  const path = template.replace(/\{(\w+)\}/g, (_, k: string) => {
    const v = given.get(k);
    if (v === undefined)
      throw new CliError(`${name} needs ${k}=<value> (${method} ${template})`, EXIT.USAGE);
    given.delete(k);
    return encodeURIComponent(v);
  });
  return { method, path, query: Object.fromEntries(given) };
}

/**
 * `bivrotha api diff --from <date> [--to <date>]`: what changed between two dated contracts, from
 * GET /changelog/diff (public: no login needed). `--to` defaults to the current contract.
 */
export async function diff(e: Env): Promise<unknown> {
  const a = e.args;
  const from = str(a, "--from");
  if (!from) throw new CliError("bivrotha api diff --from <date> [--to <date>]", EXIT.USAGE);
  const to = str(a, "--to");
  const ctx = e.ctx();
  const url = `${ctx.apiUrl}/api/v1/changelog/diff?from=${encodeURIComponent(from)}${
    to ? `&to=${encodeURIComponent(to)}` : ""
  }`;
  const res = await e.fetch(url, { headers: { "user-agent": "bivrotha-cli", ...pin(ctx) } });
  const text = await res.text();
  if (!res.ok)
    throw new CliError(
      `GET ${url.split("?")[0]}: ${errorText(res.status, text)}`,
      exitFor(res.status),
    );
  return JSON.parse(text) as unknown;
}

/**
 * `bivrotha api batch -f file.json [--atomic] [--dry-run] [--stop-on-error]` (DX-88): POST /batch
 * with the requests of the file (`{"requests": [...]}`). `--atomic` runs them in one transaction,
 * all or nothing; `--dry-run` runs the whole batch as a dry run through the body (`dryRun: true`),
 * not as `?dryRun=1` on the call, so every result is that request's dry-run result.
 */
export async function batch(e: Env): Promise<unknown> {
  const a = e.args;
  const usage = "bivrotha api batch -f file.json [--atomic] [--dry-run] [--stop-on-error]";
  // `-f` is not a valued flag of the parser: the file is the next word
  const file = str(a, "--file") ?? (has(a, "-f") ? a.pos[2] : undefined);
  if (!file && str(a, "--data") === undefined) throw new CliError(usage, EXIT.USAGE);
  const flags = new Map(a.flags);
  if (file) flags.set("--file", file);
  const body = readBody({ ...a, flags });
  if (!Array.isArray(body.requests))
    throw new CliError(`${file ?? "--data"} must be {"requests": [...]}\n${usage}`, EXIT.USAGE);
  return client({ ...e.ctx(), dryRun: false }, e.fetch).mgmt("POST", "/batch", {
    body: {
      ...body,
      ...(has(a, "--atomic") ? { atomic: true } : {}),
      ...(e.ctx().dryRun ? { dryRun: true } : {}),
      ...(has(a, "--stop-on-error") ? { stopOnError: true } : {}),
    },
  });
}

/** `bivrotha api <METHOD> </path?query> [--data '{...}' | --file f]`: any management API call. */
export async function api(e: Env): Promise<unknown> {
  const a = e.args;
  if (a.pos[1] === "diff") return diff(e);
  const usage =
    "bivrotha api GET|POST|PUT|PATCH|DELETE|batch /path [--data '{...}']\n" +
    "       bivrotha api <group.method> [key=value ...] [--data '{...}']  (sources.stats id=<uuid>)\n" +
    "       bivrotha api diff --from <date> [--to <date>]";
  const named = byName(need(a, 1, usage), a.pos.slice(2));
  if (named) {
    const body = str(a, "--data") !== undefined || str(a, "--file") !== undefined;
    return client(e.ctx(), e.fetch).mgmt(named.method, named.path, {
      query: named.query,
      ...(body ? { body: readBody(a) } : {}),
    });
  }
  const method = need(a, 1, usage).toUpperCase();
  if (method === "BATCH") return batch(e);
  if (!(METHODS as readonly string[]).includes(method)) throw new CliError(usage, EXIT.USAGE);
  const { path, query } = splitPath(need(a, 2, usage));
  const hasBody = str(a, "--data") !== undefined || str(a, "--file") !== undefined;
  return client(e.ctx(), e.fetch).mgmt(method, path, {
    query,
    ...(hasBody ? { body: readBody(a) } : {}),
  });
}

export const command: Command = {
  names: ["api"],
  run: api,
  complete: { api: ["diff", ...METHODS] },
};
