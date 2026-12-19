import { spawnSync } from "node:child_process";
import { platform } from "node:os";
import { CliError, EXIT, has, need } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

/** What `open <kind>` takes, and the management route that returns the resource with its link. */
const KINDS: Record<string, string> = {
  property: "properties",
  key: "keys",
  destination: "destinations",
  source: "sources",
  audience: "audiences",
  segment: "segments",
  journey: "journeys",
  monitor: "analytics/monitors",
  channel: "observability/channels",
  dsr: "dsr",
};

const USAGE = `bivrotha open <kind> <id> [--browser]
  Prints the dashboard URL of a resource (the \`dashboardUrl\` its API answer carries).
  --browser   open it in the default browser as well
  kinds: ${Object.keys(KINDS).join(", ")}`;

function openBrowser(url: string): boolean {
  const cmd = platform() === "darwin" ? "open" : platform() === "win32" ? "cmd" : "xdg-open";
  const args = platform() === "win32" ? ["/c", "start", "", url] : [url];
  return spawnSync(cmd, args, { stdio: "ignore" }).status === 0;
}

/** `open <kind> <id> [--browser]`: where in the dashboard a resource is. */
export async function open(e: Env): Promise<unknown> {
  const kind = need(e.args, 1, USAGE);
  const id = need(e.args, 2, USAGE);
  const path = KINDS[kind];
  if (!path)
    throw new CliError(
      `unknown kind ${kind}; use one of: ${Object.keys(KINDS).join(", ")}`,
      EXIT.USAGE,
    );
  const res = await client(e.ctx(), e.fetch).mgmt("GET", `${path}/${encodeURIComponent(id)}`);
  const url = (res as { dashboardUrl?: string } | null)?.dashboardUrl;
  if (!url) throw new CliError(`${kind} ${id} has no dashboard page`, EXIT.NOT_FOUND);
  if (has(e.args, "--browser") && !openBrowser(url))
    e.io.err(`could not open a browser; the URL is ${url}\n`);
  return { url };
}

export const command: Command = {
  names: ["open"],
  summary: "print (or open) the dashboard page of a resource: open <kind> <id>",
  help: { open: USAGE },
  run: open,
};
