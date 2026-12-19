import { CliError, EXIT, has, str } from "../args.ts";
import type { Command } from "../command.ts";
import { errorText, exitFor } from "../http.ts";

const USAGE = `bivrotha changelog [--breaking] [--since YYYY-MM-DD]
  Dated changes to the APIs, SDKs, CLI, MCP server and dashboard, newest first, with the API
  version and package versions each shipped in (GET /api/v1/changelog; needs no login).
  --breaking   only changes that need a change on your side
  --since      only entries dated on or after this day
  RSS: <api>/api/v1/changelog/feed.xml (add ?breaking=true to subscribe to breaking changes).`;

/** `changelog [--breaking] [--since day]`: the public changelog, so it works before `login`. */
export const command: Command = {
  names: ["changelog"],
  summary: "what changed and in which versions [--breaking] [--since YYYY-MM-DD]",
  help: { changelog: USAGE },
  async run(e) {
    const q = new URLSearchParams();
    if (has(e.args, "--breaking")) q.set("breaking", "true");
    const since = str(e.args, "--since");
    if (since) q.set("since", since);
    const url = `${e.ctx().apiUrl}/api/v1/changelog${q.toString() ? `?${q}` : ""}`;
    let res: Awaited<ReturnType<typeof e.fetch>>;
    try {
      res = await e.fetch(url, { headers: { "user-agent": "bivrotha-cli" } });
    } catch (err) {
      const why = err instanceof Error ? err.message : String(err);
      throw new CliError(`GET ${url}: ${why}`, EXIT.UNAVAILABLE);
    }
    const text = await res.text();
    if (!res.ok) {
      throw new CliError(`GET ${url}: ${errorText(res.status, text)}`, exitFor(res.status));
    }
    return JSON.parse(text) as unknown;
  },
};
