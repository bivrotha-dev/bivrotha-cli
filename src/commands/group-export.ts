import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { CliError, EXIT, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const enc = encodeURIComponent;

export const GROUP_EXPORT_HELP = `bivrotha group export <group> [--subject <ref>] [--out file.ndjson]
  Everything held about one group as NDJSON (GET /api/v1/profiles/groups/export; needs data.export):
  a manifest line, one {table,row} line per row, then {done:true,counts,sha256}. --subject limits
  it to one person in the group. Without --out the file goes to stdout. A file without the done
  line is an error. The file is also the hand-over format.
bivrotha group erase <group> [--subject <ref>]
  Erase what is attributed to the group (its events, traits, audience memberships, preferences,
  journeys, scores) and the group itself; with --subject only that person in that group. Files a
  data-subject request (POST /dsr, kind delete): follow it with \`bivrotha dsr get <id>\`, its
  signed evidence names the group. Org-wide history changes; this cannot be undone.`;

/** `group export`: streams the file as it arrives; a cut-short file is deleted and fails. */
async function exportGroup(e: Env): Promise<undefined> {
  const a = e.args;
  const group = need(a, 2, GROUP_EXPORT_HELP);
  const subject = str(a, "--subject");
  const out = str(a, "--out") ?? str(a, "-o");
  const ctx = e.ctx();
  if (!ctx.token)
    throw new CliError("not logged in: run `bivrotha login` or pass --token", EXIT.AUTH);
  if (!ctx.org) throw new CliError("no org: pass --org or set one in the profile", EXIT.USAGE);
  const c = client(ctx, e.fetch);
  const q = `orgId=${enc(ctx.org)}&group=${enc(group)}${subject ? `&subject=${enc(subject)}` : ""}`;
  const r = await c.fetch(`${ctx.apiUrl}/api/v1/profiles/groups/export?${q}`, {
    headers: { authorization: `Bearer ${ctx.token}`, "user-agent": "bivrotha-cli" },
  });
  if (!r.ok || !r.body)
    throw new CliError(
      `group export: HTTP ${r.status}`,
      r.status === 404 ? EXIT.NOT_FOUND : r.status === 403 ? EXIT.AUTH : EXIT.ERROR,
    );
  if (out) writeFileSync(out, "");
  const dec = new TextDecoder();
  const reader = r.body.getReader();
  let tail = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const text = dec.decode(value, { stream: true });
      if (out) appendFileSync(out, text);
      else e.io.out(text);
      tail = (tail + text).slice(-400);
    }
  } catch (err) {
    if (out) rmSync(out, { force: true });
    throw new CliError(
      `download cut short: ${err instanceof Error ? err.message : err}`,
      EXIT.UNAVAILABLE,
    );
  }
  if (!tail.includes('"done":true')) {
    if (out) rmSync(out, { force: true });
    throw new CliError("the group export has no done line: it was cut short", EXIT.UNAVAILABLE);
  }
  if (out) e.io.out(`wrote ${out}\n`);
  return undefined;
}

/** `group erase`: POST /dsr with kind delete and the group. */
function eraseGroup(e: Env): Promise<unknown> {
  const a = e.args;
  const group = need(a, 2, GROUP_EXPORT_HELP);
  const subject = str(a, "--subject");
  const ctx = e.ctx();
  if (!ctx.org) throw new CliError("no org: pass --org or set one in the profile", EXIT.USAGE);
  return client(ctx, e.fetch).mgmt("POST", "dsr", {
    body: { orgId: ctx.org, kind: "delete", group, ...(subject ? { subject } : {}) },
  });
}

export function groupExport(e: Env): Promise<unknown> {
  const verb = e.args.pos[1];
  if (verb === "export") return exportGroup(e);
  if (verb === "erase") return eraseGroup(e);
  throw usage(GROUP_EXPORT_HELP);
}

export const command: Command = {
  names: ["group", "groups"],
  when: (a) => a.pos[1] === "export" || a.pos[1] === "erase",
  run: groupExport,
  summary: "group export|erase <group>   a group's data as a file, or erase it (MK-13)",
  complete: { group: ["export", "erase"] },
};
