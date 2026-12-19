import { readFileSync } from "node:fs";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const HELP = `bivrotha connectors test <connector> <sourceKey> --body <file> [--header=Name=value ...] [--content-type=<type>] [--check-signature] [--mapping=<file>]
bivrotha connectors stats <connector> <sourceKey> [--days <1-90>]
  test    Shows what a sample request would become, without ingesting, queueing or counting it (IN-39):
          the events it would produce, or the first refusal and its code (bad_signature, stale_timestamp,
          unmapped_type, bad_payload, invalid_envelope).
          --body            the sample body: a file with the exact bytes (a form body, or JSON)
          --header          a request header the connector reads, written --header=Name=value; repeat it
          --content-type    the body's type (default application/json for a JSON file)
          --check-signature also verify the signature headers against the source's secret
          --mapping         a JSON file with a mapping to try instead of the saved one
  stats   What happened to the source's requests over --days (default 7): accepted, ignored, bad_signature,
          stale_timestamp, unmapped_type, bad_payload, the event types the source does not map, and the newest
          example of each refusal.`;

// `bivrotha connectors --help` is one topic, and a topic is declared by one text per command file, so this
// text carries connectors-backfill.ts's lines too (this file sorts after it, so this one is printed).
const BACKFILL_HELP = `bivrotha connectors backfill <connector> <sourceKey> --since <date> [--until <date>] [--types t1,t2]
bivrotha connectors backfill status <connector> <sourceKey> [--job <id>]
  Reads the source's history with its API token and maps it like the webhooks (IN-34); see connectors-backfill.ts.`;

const file = (path: string, what: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch (err) {
    throw new CliError(
      `cannot read ${what} ${path}: ${err instanceof Error ? err.message : err}`,
      EXIT.USAGE,
    );
  }
};

/** `--header=Name=value` (and `--header Name=value`, which the parser reads as a switch and a word). */
function headers(e: Env): Record<string, string> {
  const given = [...(e.args.all.get("--header") ?? [])];
  if (e.args.flags.get("--header") === true) given.push(...e.args.pos.slice(4));
  const out: Record<string, string> = {};
  for (const h of given) {
    const i = h.indexOf("=");
    if (i <= 0) throw usage(`--header wants Name=value, got ${h}`);
    out[h.slice(0, i).trim()] = h.slice(i + 1);
  }
  return out;
}

const path = (connector: string, sourceKey: string, leaf: string) =>
  `connectors/${encodeURIComponent(connector)}/${encodeURIComponent(sourceKey)}/${leaf}`;

/** `connectors test` and `connectors stats`; the other `connectors` verbs go to the resource. */
export async function diagnose(e: Env): Promise<unknown> {
  const a = e.args;
  const verb = a.pos[1];
  const connector = need(a, 2, HELP);
  const sourceKey = need(a, 3, HELP);
  const c = client(e.ctx(), e.fetch);
  if (verb === "stats") {
    const days = str(a, "--days");
    return c.mgmt("GET", path(connector, sourceKey, "stats"), { query: days ? { days } : {} });
  }
  const bodyFile = str(a, "--body");
  if (!bodyFile) throw usage(HELP);
  const raw = file(bodyFile, "the sample body");
  const mappingFile = str(a, "--mapping");
  const contentType = str(a, "--content-type");
  const hdrs = headers(e);
  return c.mgmt("POST", path(connector, sourceKey, "test"), {
    body: {
      body: raw,
      ...(Object.keys(hdrs).length ? { headers: hdrs } : {}),
      ...(contentType ? { contentType } : {}),
      ...(has(a, "--check-signature") ? { checkSignature: true } : {}),
      ...(mappingFile ? { mapping: JSON.parse(file(mappingFile, "the mapping")) } : {}),
    },
  });
}

export const command: Command = {
  names: ["connectors", "connector"],
  when: (a) => a.pos[1] === "test" || a.pos[1] === "stats",
  run: diagnose,
  summary:
    "connectors test|stats <connector> <sourceKey>: dry-run a sample, or see what happened to a source's requests",
  help: { connectors: `${BACKFILL_HELP}\n${HELP}` },
  complete: { connectors: ["backfill", "test", "stats"] },
};
