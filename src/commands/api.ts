import { CliError, EXIT, has, need, str } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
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
  const usage = "bivrotha api GET|POST|PUT|PATCH|DELETE|batch /path [--data '{...}']";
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

export const command: Command = { names: ["api"], run: api };
