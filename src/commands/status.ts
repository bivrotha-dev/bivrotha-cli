import { CliError, EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client, errorText, exitFor } from "../http.ts";

const USAGE = `bivrotha status maintenance [--from <iso>] [--to <iso>]
  Scheduled maintenance windows that overlap the range, default now to 30 days
  (GET /api/v1/status/maintenance; public, no login). Exit code 0 even when there are windows.
bivrotha status impact <incident-id>
  Did this status incident touch your org: failed requests, delayed or dead-lettered events and
  failed or delayed deliveries against a baseline (GET /api/v1/status/incidents/{id}/impact).
bivrotha status subscriptions test <subscription-id>
  Sends one signed test delivery to a status subscription and prints how it went.`;

/** `status [maintenance|impact|subscriptions test]`: the status page from the terminal. */
export const command: Command = {
  names: ["status"],
  summary:
    "scheduled maintenance, whether an incident touched your org, test a status subscription",
  help: { status: USAGE },
  complete: { status: ["maintenance", "impact", "subscriptions"] },
  async run(e) {
    const sub = e.args.pos[1];
    if (sub === "maintenance") {
      const ctx = e.ctx();
      const q = new URLSearchParams();
      for (const k of ["from", "to"]) {
        const v = str(e.args, `--${k}`);
        if (v) q.set(k, v);
      }
      const url = `${ctx.apiUrl}/api/v1/status/maintenance${q.toString() ? `?${q}` : ""}`;
      let res: Awaited<ReturnType<typeof e.fetch>>;
      try {
        res = await e.fetch(url, { headers: { "user-agent": "bivrotha-cli" } });
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        throw new CliError(`GET ${url}: ${why}`, EXIT.UNAVAILABLE);
      }
      const text = await res.text();
      if (!res.ok)
        throw new CliError(`GET ${url}: ${errorText(res.status, text)}`, exitFor(res.status));
      return JSON.parse(text) as unknown;
    }
    if (sub === "impact") {
      const id = e.args.pos[2];
      if (!id) throw usage("bivrotha status impact <incident-id>");
      return client(e.ctx(), e.fetch).mgmt(
        "GET",
        `status/incidents/${encodeURIComponent(id)}/impact`,
      );
    }
    if (sub === "subscriptions" && e.args.pos[2] === "test") {
      const id = e.args.pos[3];
      if (!id) throw usage("bivrotha status subscriptions test <subscription-id>");
      return client(e.ctx(), e.fetch).mgmt(
        "POST",
        `status/subscriptions/${encodeURIComponent(id)}/test`,
        { body: {} },
      );
    }
    throw usage(sub === undefined ? USAGE : `unknown status command "${sub}"\n${USAGE}`);
  },
};
