import { readFile, writeFile } from "node:fs/promises";
import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client, pin } from "../http.ts";

const enc = encodeURIComponent;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** The most subjects the edge takes in one check. */
const MAX_CHECK = 1000;

const EXPORT_USAGE = `bivrotha audience export <audienceId> [--columns subject,trait.plan,...] [--format csv|ndjson] [--purpose p] [--channel c] [--dedupe profile|subject] [--out file] [--wait]
  Exports the members of an audience in the columns you name (default subject; at most 30:
  subject, profileId, enteredAt, source, expiresAt, trait.<path>, computed.<name>, score.<model>,
  feature.<key>, preference.<key>, id.account, id.external.<namespace>, id.hashed_email,
  id.hashed_phone). The file is made in the background: the command prints the export id; with
  --wait it follows the job and, with --out, saves the gzip file (kept 7 days; the link is good once,
  for 15 minutes). Columns policy withholds for the purpose come back empty and are listed in
  withheldColumns. Needs data.export.`;

const CHECK_USAGE = `bivrotha lookup membership <audienceId> --subjects-file <file>
bivrotha audience members <audienceId> --subjects-file <file>
  Which of the subjects (one per line, or comma-separated) are in the audience now. Reads any
  number; sends them 1,000 at a time with a server key (BIVROTHA_API_KEY). Prints
  {audienceId, checked, members, denied}.`;

type Export = {
  id: string;
  status: string;
  error?: string | null;
  downloadUrl?: string | null;
} & Record<string, unknown>;

async function exportAudience(e: Parameters<Command["run"]>[0]): Promise<unknown> {
  const a = e.args;
  const id = need(a, 2, EXPORT_USAGE);
  const c = client(e.ctx(), e.fetch);
  const columns = str(a, "--columns")
    ?.split(",")
    .map((x) => x.trim())
    .filter(Boolean);
  const started = (await c.mgmt("POST", `audiences/${enc(id)}/exports`, {
    body: {
      ...(columns?.length ? { columns } : {}),
      ...(str(a, "--format") ? { format: str(a, "--format") } : {}),
      ...(str(a, "--purpose") ? { purpose: str(a, "--purpose") } : {}),
      ...(str(a, "--channel") ? { channel: str(a, "--channel") } : {}),
      ...(str(a, "--dedupe") ? { dedupe: str(a, "--dedupe") } : {}),
    },
  })) as Export;
  if (!has(a, "--wait")) return started;
  let s: Export;
  for (;;) {
    s = (await c.mgmt("GET", `audiences/${enc(id)}/exports/${enc(started.id)}`)) as Export;
    if (s.status === "done" || s.status === "failed") break;
    await sleep(2000);
  }
  if (s.status === "failed") {
    e.io.err(`export failed${s.error ? `: ${s.error}` : ""}`);
    e.io.out(JSON.stringify(s, null, 2));
    return 1;
  }
  const out = str(a, "--out");
  if (!out || !s.downloadUrl) return s;
  const ctx = e.ctx();
  const r = await e.fetch(`${ctx.apiUrl}${s.downloadUrl}`, {
    method: "GET",
    headers: { "user-agent": "bivrotha-cli", authorization: `Bearer ${ctx.token}`, ...pin(ctx) },
  });
  if (!r.ok)
    throw new CliError(`HTTP ${r.status} ${(await r.text()).slice(0, 300)}`, EXIT.UNAVAILABLE);
  await writeFile(out, Buffer.from(await r.arrayBuffer()));
  return { ...s, downloadUrl: undefined, savedTo: out };
}

async function checkMembers(e: Parameters<Command["run"]>[0]): Promise<unknown> {
  const a = e.args;
  const id = need(a, 2, CHECK_USAGE);
  const file = str(a, "--subjects-file");
  if (!file) throw usage(CHECK_USAGE);
  const subjects = [
    ...new Set(
      (await readFile(file, "utf8"))
        .split(/[\n,]+/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
  if (!subjects.length) throw usage(`${file} names no subjects\n${CHECK_USAGE}`);
  const c = client(e.ctx(), e.fetch);
  const out = { audienceId: id, checked: 0, members: [] as unknown[], denied: 0 };
  for (let at = 0; at < subjects.length; at += MAX_CHECK) {
    const r = (await c.edge("POST", `v1/audiences/${enc(id)}/members:check`, {
      body: { subjects: subjects.slice(at, at + MAX_CHECK) },
    })) as { checked: number; members: unknown[]; denied: number };
    out.checked += r.checked;
    out.denied += r.denied;
    out.members.push(...r.members);
  }
  return out;
}

export const command: Command[] = [
  {
    names: ["audience", "audiences"],
    when: (a) => a.pos[1] === "export",
    run: exportAudience,
    summary: "`audience export <id> [--columns a,b] [--format csv|ndjson] [--out f] [--wait]`",
    help: { "audience export": EXPORT_USAGE },
    complete: { audience: ["export"] },
  },
  {
    names: ["audience", "audiences"],
    when: (a) => a.pos[1] === "members" && has(a, "--subjects-file"),
    run: checkMembers,
    help: { "audience members": CHECK_USAGE },
  },
  {
    names: ["lookup"],
    when: (a) => a.pos[1] === "membership",
    run: checkMembers,
    help: { "lookup membership": CHECK_USAGE },
  },
];
