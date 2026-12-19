import { CliError, EXIT, need, str } from "../args.ts";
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

/** `bivrotha api <METHOD> </path?query> [--data '{...}' | --file f]`: any management API call. */
export async function api(e: Env): Promise<unknown> {
  const a = e.args;
  if (a.pos[1] === "diff") return diff(e);
  const usage =
    "bivrotha api GET|POST|PUT|PATCH|DELETE /path [--data '{...}']\n" +
    "       bivrotha api diff --from <date> [--to <date>]";
  const method = need(a, 1, usage).toUpperCase();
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
