import { CliError, EXIT, str } from "../args.ts";
import type { Command } from "../command.ts";
import { errorText, exitFor } from "../http.ts";

const USAGE = `bivrotha edge-limits [--property <id>]
  Every limit the edge enforces now (GET /v1/limits on the edge): body, batch and attribute caps,
  rate.scopes (each bucket and who it applies to), serverBatch, import, lookalike and ids.
  Needs no login. With an edge key (bivrotha use key <secret>, or BIVROTHA_API_KEY) and a property
  (--property, or bivrotha use property) the answer also has a \`credential\` block: that key's scopes,
  mode, event policy (oversize) and how much of each rate bucket is left. A wrong key is a 401.
  Counts are kept per edge replica. -o json prints the whole document.`;

/** `edge-limits [--property id]`: the edge's whole limits document, with this credential's state when one is set. */
export const command: Command = {
  names: ["edge-limits"],
  summary: "every limit the edge enforces, and this key's live rate state [--property <id>]",
  help: { "edge-limits": USAGE },
  async run(e) {
    const ctx = e.ctx();
    const property = str(e.args, "--property") ?? ctx.property;
    const headers: Record<string, string> = { "user-agent": "bivrotha-cli" };
    if (ctx.apiKey && property) {
      headers["x-bivrotha-property"] = property;
      headers["x-bivrotha-secret"] = ctx.apiKey;
    }
    const url = `${ctx.edgeUrl}/v1/limits`;
    let res: Awaited<ReturnType<typeof e.fetch>>;
    try {
      res = await e.fetch(url, { headers });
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
