import { CliError, EXIT, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { errorText, exitFor } from "../http.ts";

const USAGE = `bivrotha docs <query> [--kind page|section|package|operation] [--limit 1..50]
  Searches the docs, the package READMEs and every API operation (GET /api/v1/docs/search; needs no
  login). One row per hit: its kind, where it is, the page as Markdown and a snippet. Fetch the
  Markdown url to read one page instead of the whole llms-full.txt.
  --kind    only pages, sections, packages or operations
  --limit   how many hits (default 10)`;

interface Hit {
  title: string;
  heading: string;
  kind: string;
  url: string;
  markdownUrl: string;
  snippet: string;
}

/** `docs <query>`: the public docs search, so it works before `login`. */
export const command: Command = {
  names: ["docs"],
  summary: "search the docs, package READMEs and API operations: docs <query>",
  help: { docs: USAGE },
  async run(e) {
    const q = e.args.pos.slice(1).join(" ").trim();
    if (!q)
      throw usage("bivrotha docs <query> [--kind page|section|package|operation] [--limit n]");
    const params = new URLSearchParams({ q });
    const kind = str(e.args, "--kind");
    if (kind) params.set("kind", kind);
    const limit = str(e.args, "--limit");
    if (limit) params.set("limit", limit);
    const url = `${e.ctx().apiUrl}/api/v1/docs/search?${params}`;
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
    return (JSON.parse(text) as { results: Hit[] }).results.map((h) => ({
      kind: h.kind,
      page: h.heading === h.title ? h.title : `${h.title}: ${h.heading}`,
      url: h.url,
      markdown: h.markdownUrl,
      snippet: h.snippet,
    }));
  },
};
