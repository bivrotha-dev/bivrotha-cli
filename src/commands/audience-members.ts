import { readFile } from "node:fs/promises";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client, pin } from "../http.ts";

const enc = encodeURIComponent;

const USAGE = `bivrotha audience members add <audienceId> [<subject>...] [--file list.csv] [--expires-at <time>] [--type auto|subject|email|hashed_email|account] [--column <name|n>] [--create-missing] [--wait]
bivrotha audience members remove <audienceId> <subject>...
  add puts people in an audience by hand (a static list, or a rule audience: they stay until removed
  or expired). Subjects are keys, e-mail addresses, hashed_email:<sha256>, contact:<token> or
  ext:<namespace>:<id>; an address is resolved to the person it names. --expires-at (an ISO time in the
  future) makes them leave then, with audience_exited cause expired. --file reads a CSV (up to
  1,000,000 rows, 50 MB; --column names or numbers the column of identifiers, default the first one
  named subject, email, hashed_email, account or id) and runs it as a background job: the command
  prints the import id; with --wait it follows the job and prints how many were added and how many
  named nobody (download them from .../members/imports/<id>/unresolved). --create-missing keeps
  e-mail and account references that name nobody yet. Needs audiences.manage.`;

type Import = { importId: string; status: string; error?: string | null } & Record<string, unknown>;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `audience members add|remove`: any other `audience` word is the management resource. */
export const command: Command = {
  names: ["audience", "audiences"],
  when: (a) => a.pos[1] === "members" && (a.pos[2] === "add" || a.pos[2] === "remove"),
  summary: "`audience members add|remove <id> [--file list.csv] [--expires-at <time>]`",
  help: { "audience members": USAGE },
  complete: { audience: ["members"] },
  async run(e) {
    const a = e.args;
    const op = a.pos[2];
    const id = need(a, 3, USAGE);
    const c = client(e.ctx(), e.fetch);
    const subjects = a.pos.slice(4);
    const expiresAt = str(a, "--expires-at");
    if (op === "remove") {
      if (!subjects.length) throw usage(USAGE);
      return c.mgmt("POST", `audiences/${enc(id)}/members`, { body: { remove: subjects } });
    }
    const file = str(a, "--file");
    if (!file) {
      if (!subjects.length) throw usage(USAGE);
      return c.mgmt("POST", `audiences/${enc(id)}/members`, {
        body: {
          add: subjects,
          ...(expiresAt ? { expiresAt } : {}),
          ...(str(a, "--type") ? { idType: str(a, "--type") } : {}),
          ...(has(a, "--create-missing") ? { createMissing: true } : {}),
        },
      });
    }
    const ctx = e.ctx();
    if (!ctx.token)
      throw new CliError(
        "not logged in: run `bivrotha login`, pass --token, or set BIVROTHA_TOKEN",
        EXIT.AUTH,
      );
    const q = new URLSearchParams({ ...(ctx.org ? { orgId: ctx.org } : {}) });
    for (const [flag, name] of [
      ["--type", "type"],
      ["--column", "column"],
      ["--expiry-column", "expiryColumn"],
      ["--expires-at", "expiresAt"],
    ] as const) {
      const v = str(a, flag);
      if (v) q.set(name, v);
    }
    if (has(a, "--create-missing")) q.set("createMissing", "true");
    const r = await e.fetch(`${ctx.apiUrl}/api/v1/audiences/${enc(id)}/members/import?${q}`, {
      method: "POST",
      headers: {
        "user-agent": "bivrotha-cli",
        authorization: `Bearer ${ctx.token}`,
        "content-type": "text/csv",
        ...pin(ctx),
      },
      body: await readFile(file),
    });
    const text = await r.text();
    if (!r.ok) throw new CliError(`HTTP ${r.status} ${text.slice(0, 300)}`, EXIT.UNAVAILABLE);
    const started = JSON.parse(text) as Import;
    if (!has(a, "--wait")) return started;
    // follow the job: the import is done when it is not queued or running
    for (;;) {
      const s = (await c.mgmt(
        "GET",
        `audiences/${enc(id)}/members/imports/${enc(started.importId)}`,
      )) as Import;
      if (s.status !== "queued" && s.status !== "running") {
        if (s.status !== "succeeded") {
          e.io.err(`import ${s.status}${s.error ? `: ${s.error}` : ""}`);
          e.io.out(JSON.stringify(s, null, 2));
          return 1;
        }
        return s;
      }
      await sleep(2000);
    }
  },
};
