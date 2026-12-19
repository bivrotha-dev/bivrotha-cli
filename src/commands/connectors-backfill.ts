import { need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const HELP = `bivrotha connectors backfill <connector> <sourceKey> --since <date> [--until <date>] [--types t1,t2]
bivrotha connectors backfill status <connector> <sourceKey> [--job <id>]
  Reads the source's history with its API token and maps it like the webhooks (IN-34).
  --since   first day to read, 2026-01-01 or RFC 3339 (at most 395 days back)
  --until   last day (default: now)
  --types   vendor event types to read (default: all the connector can)
  The key is the source's stored key. To store a new restricted read-only key first, put it in
  BIVROTHA_CONNECTOR_API_TOKEN (never on the command line). A key that can write is refused.
  Prints the job; follow it with 'bivrotha jobs wait <id>' or 'connectors backfill status'.
  Running it twice adds no duplicate events.`;

/** `connectors backfill ...`: start or read a connector history backfill. Other `connectors` verbs go to the resource. */
export async function backfill(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  if (a.pos[2] === "status") {
    const connector = need(a, 3, HELP);
    const sourceKey = need(a, 4, HELP);
    const job = str(a, "--job");
    return c.mgmt(
      "GET",
      `connectors/${encodeURIComponent(connector)}/${encodeURIComponent(sourceKey)}/backfill`,
      { query: job ? { jobId: job } : {} },
    );
  }
  const connector = need(a, 2, HELP);
  const sourceKey = need(a, 3, HELP);
  const since = str(a, "--since");
  if (!since) throw usage(HELP);
  const until = str(a, "--until");
  const types = str(a, "--types");
  const apiToken = e.env.BIVROTHA_CONNECTOR_API_TOKEN;
  return c.mgmt(
    "POST",
    `connectors/${encodeURIComponent(connector)}/${encodeURIComponent(sourceKey)}/backfill`,
    {
      body: {
        since,
        ...(until ? { until } : {}),
        ...(types ? { types: types.split(",").map((t) => t.trim()) } : {}),
        ...(apiToken ? { apiToken } : {}),
      },
    },
  );
}

export const command: Command = {
  names: ["connectors", "connector"],
  when: (a) => a.pos[1] === "backfill",
  run: backfill,
  summary: "connectors backfill <connector> <sourceKey> --since <date>: read a source's history",
  help: { connectors: HELP },
  complete: { connectors: ["backfill"] },
};
