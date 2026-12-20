import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const PULLS_HELP = `bivrotha pulls create --property <id> --name <name> --every <minutes> (--connector <id> [--since <date>] | --config '<json>') [--purposes analytics,...]
bivrotha pulls list
bivrotha pulls run <id>
bivrotha pulls runs <id> [--limit n]
bivrotha pulls update <id> [--name n] [--every minutes] [--config '<json>'] [--enable|--disable]
bivrotha pulls delete <id>
  Pull sources read a vendor API (a connector of GET /connectors/catalog that supports it) or a bucket (s3, gcs, azure, r2) on a schedule
  and queue what they read as events. --every is the minutes between runs, 15 to 10080. --since is where
  the first vendor run starts (some vendors keep only a limited history). --config is the JSON config: a store connector
  {"shop":"acme.example-shop.test"}; a bucket {"provider":"s3","bucket":"b","prefix":"events/","format":"ndjson",
  "mode":"events","region":"eu-west-1"} (with a "mapping" for csv files and for mode traits); give --config
  without --connector for a bucket source. The read-only credential is read from BIVROTHA_PULL_SECRET and
  never from the command line (the vendor's restricted read-only key, or for a bucket a JSON document such as
  {"accessKey":"...","secretKey":"..."}). A run reads at most 5,000 records or 60 seconds and continues
  next time; an organisation runs one pull at a time. 'pulls run' answers with the job.
  Also available as \`bivrotha pull-sources\`.`;

const enc = encodeURIComponent;

function json(e: Env, flag: string): Record<string, unknown> | undefined {
  const v = str(e.args, flag);
  if (v === undefined) return undefined;
  try {
    const o = JSON.parse(v) as unknown;
    if (o && typeof o === "object" && !Array.isArray(o)) return o as Record<string, unknown>;
  } catch {}
  throw new CliError(`${flag} must be a JSON object`, EXIT.USAGE);
}

function minutes(e: Env): number | undefined {
  const v = str(e.args, "--every");
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 15 || n > 10080) throw usage("--every <minutes, 15 to 10080>");
  return n;
}

const purposes = (e: Env): string[] | undefined =>
  str(e.args, "--purposes")
    ?.split(",")
    .map((p) => p.trim())
    .filter(Boolean);

/** `pulls create|list|run|runs|update|delete`. */
export async function pulls(e: Env, rest: string[]): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const what = rest[0] ?? "list";
  const id = () => enc(need(a, 2, PULLS_HELP));
  if (what === "list" || what === "ls") return c.mgmt("GET", "sources/pulls");
  if (what === "run") return c.mgmt("POST", `sources/pulls/${id()}/run`, { body: {} });
  if (what === "runs")
    return c.mgmt("GET", `sources/pulls/${id()}/runs`, { query: { limit: str(a, "--limit") } });
  if (what === "delete" || what === "rm") return c.mgmt("DELETE", `sources/pulls/${id()}`);
  if (what === "update") {
    const secret = e.env.BIVROTHA_PULL_SECRET;
    const body: Record<string, unknown> = {
      ...(str(a, "--name") ? { name: str(a, "--name") } : {}),
      ...(minutes(e) !== undefined ? { scheduleMinutes: minutes(e) } : {}),
      ...(json(e, "--config") ? { config: json(e, "--config") } : {}),
      ...(purposes(e) ? { purposes: purposes(e) } : {}),
      ...(secret ? { secret } : {}),
      ...(has(a, "--enable") ? { enabled: true } : has(a, "--disable") ? { enabled: false } : {}),
    };
    if (!Object.keys(body).length) throw usage(PULLS_HELP);
    return c.mgmt("PATCH", `sources/pulls/${id()}`, { body });
  }
  if (what !== "create") throw usage(PULLS_HELP);
  const secret = e.env.BIVROTHA_PULL_SECRET;
  if (!secret)
    throw new CliError("set BIVROTHA_PULL_SECRET to the read-only credential", EXIT.USAGE);
  const connector = str(a, "--connector");
  const every = minutes(e);
  const property = str(a, "--property");
  const name = str(a, "--name");
  if (!property || !name || every === undefined) throw usage(PULLS_HELP);
  const config = json(e, "--config");
  const day = str(a, "--since");
  const since = day ? new Date(day) : undefined;
  if (since && Number.isNaN(since.getTime())) throw usage("--since <2026-12-01 or RFC 3339>");
  if (!connector && !config) throw usage(PULLS_HELP);
  return c.mgmt("POST", "sources/pulls", {
    body: {
      propertyId: property,
      kind: connector ? "vendor_api" : "bucket",
      ...(connector ? { connector } : {}),
      name,
      scheduleMinutes: every,
      ...(since ? { since: since.toISOString() } : {}),
      secret,
      ...(config ? { config } : {}),
      ...(purposes(e) ? { purposes: purposes(e) } : {}),
    },
  });
}

export const command: Command = {
  names: ["pulls", "pull-sources"],
  run: (e) => pulls(e, e.args.pos.slice(1)),
  summary: "pulls create|list|run|runs: scheduled vendor API and bucket fetches",
  help: { pulls: PULLS_HELP, "pull-sources": PULLS_HELP },
  complete: { pulls: ["create", "list", "run", "runs", "update", "delete"] },
};
