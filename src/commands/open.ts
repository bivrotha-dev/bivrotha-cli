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

/** The list page of a kind (no id), as a path with its fragment; stable routes of docs/reference/dashboard-urls.md. */
export const LIST_PAGES: Record<string, string> = {
  property: "/properties",
  key: "/properties",
  destination: "/integrations",
  source: "/integrations",
  audience: "/audiences",
  segment: "/audiences",
  journey: "/journeys",
  monitor: "/analytics#monitors",
  channel: "/observability#channels",
  dsr: "/privacy#requests",
  schema: "/data-studio/schemas",
  plan: "/data-studio/plan",
  quarantine: "/data-studio/quarantine",
  health: "/data-studio/health",
  debugger: "/developers/debugger",
  billing: "/billing",
  org: "/org",
  identity: "/identity",
  lookalike: "/lookalikes",
  observability: "/observability",
  privacy: "/privacy",
};

const USAGE = `bivrotha open <kind> [<id>] [--browser | --no-browser]
bivrotha where <kind> [<id>]
  Prints the dashboard URL of a resource (the \`dashboardUrl\` its API answer carries), or of the kind's
  list page when you give no id. \`open\` also opens it in the default browser on a terminal (always with --browser, never with
  --no-browser, in CI or when piped); \`where\` only prints.
  The dashboard origin of a list page comes from your property links, BIVROTHA_DASHBOARD_URL or app.bivrotha.com.
  kinds with an id: ${Object.keys(KINDS).join(", ")}
  list pages: ${Object.keys(LIST_PAGES).join(", ")}
Examples:
  bv open audience            # the audiences page
  bv where destination d_1    # print, do not open
  bv open property p_1 --no-browser`;

function openBrowser(url: string): boolean {
  const cmd = platform() === "darwin" ? "open" : platform() === "win32" ? "cmd" : "xdg-open";
  const args = platform() === "win32" ? ["/c", "start", "", url] : [url];
  return spawnSync(cmd, args, { stdio: "ignore" }).status === 0;
}

/** The dashboard URL of `<kind> [id]`; nothing is opened. */
export async function where(e: Env): Promise<{ url: string }> {
  const kind = need(e.args, 1, USAGE);
  const id = e.args.pos[2];
  const c = client(e.ctx(), e.fetch);
  if (id) {
    const path = KINDS[kind];
    if (!path)
      throw new CliError(
        `unknown kind ${kind}; use one of: ${Object.keys(KINDS).join(", ")}`,
        EXIT.USAGE,
      );
    const res = await c.mgmt("GET", `${path}/${encodeURIComponent(id)}`);
    const url = (res as { dashboardUrl?: string } | null)?.dashboardUrl;
    if (!url) throw new CliError(`${kind} ${id} has no dashboard page`, EXIT.NOT_FOUND);
    return { url };
  }
  const page = LIST_PAGES[kind];
  if (!page)
    throw new CliError(
      `no list page for ${kind}; use one of: ${Object.keys(LIST_PAGES).join(", ")}, or give an id`,
      EXIT.USAGE,
    );
  let origin = e.env.BIVROTHA_DASHBOARD_URL?.replace(/\/$/, "");
  if (!origin) {
    // a property's own link carries the dashboard origin of this deployment
    const rows = (await c.mgmt("GET", "properties").catch(() => null)) as unknown;
    const list = (Array.isArray(rows) ? rows : ((rows as { items?: unknown[] })?.items ?? [])) as {
      dashboardUrl?: string;
    }[];
    const link = list.find((r) => r.dashboardUrl)?.dashboardUrl;
    origin = link ? new URL(link).origin : "https://app.bivrotha.com";
  }
  const [path = "", frag] = page.split("#");
  const org = e.ctx().org;
  return {
    url: `${origin}${path}${org ? `?orgId=${encodeURIComponent(org)}` : ""}${frag ? `#${frag}` : ""}`,
  };
}

/** `open <kind> [id] [--browser]`: where in the dashboard a resource is, opened on request. */
export async function open(e: Env): Promise<unknown> {
  const r = await where(e);
  const launch = has(e.args, "--browser") || (e.tty && !e.env.CI && !has(e.args, "--no-browser"));
  if (launch && !openBrowser(r.url)) e.io.err(`could not open a browser; the URL is ${r.url}\n`);
  return r;
}

export const command: Command[] = [
  {
    names: ["open"],
    summary: "print (or open) the dashboard page of a resource or kind: open <kind> [<id>]",
    help: { open: USAGE, where: USAGE },
    run: open,
  },
  {
    names: ["where"],
    summary: "print the dashboard URL of a resource or kind: where <kind> [<id>]",
    run: where,
  },
];
