import { readFileSync, writeFileSync } from "node:fs";
import { EXIT, parseArgs } from "../args.ts";
import { outputMode, render } from "../output.ts";
import {
  type Api,
  applyChanges,
  decideApproval,
  fetchPolicy,
  fetchState,
  findApproval,
  planNotes,
  planWithState,
  recordState,
  requestApproval,
  sensitive,
} from "./client.ts";
import { adapter, type Item, KINDS } from "./kinds.ts";
import { loadConfig } from "./load.ts";
import { type Change, comparedFields, formatPlan, planDigest } from "./plan.ts";
import { stringifyYaml } from "./yaml.ts";

/**
 * `bivrotha plan|apply|approval` (config as code, CFG-1..8). `apply --dry-run` prints the plan
 * and applies nothing. Exit codes (args.ts EXIT): 0 ok, 1 error, 2 changes (--detailed-exitcode),
 * 7 approval needed.
 */

export interface IO {
  out(s: string): void;
  err(s: string): void;
  confirm?(question: string): Promise<boolean>;
}

const opt = (args: string[], name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const opts = (args: string[], name: string) =>
  args.flatMap((a, i) => (a === name && args[i + 1] ? [args[i + 1] as string] : []));
const VALUED = [
  "--api",
  "--org",
  "--env",
  "--var",
  "--on-drift",
  "--markdown",
  "--source",
  "--confirm-env",
  "--comment",
  "--target",
  "--out",
  "--plan",
];
const positional = (args: string[]) =>
  args.find((a, i) => !a.startsWith("-") && !VALUED.includes(args[i - 1] ?? ""));

/** `defaults` is the CLI profile (bivrotha login / use); flags and environment variables win over it. */
export function apiFrom(args: string[], env = process.env, defaults: Partial<Api> = {}): Api {
  const legacy = (name: string, old: string) => {
    if (env[name]) return env[name];
    if (env[old]) process.stderr.write(`warning: ${old} is deprecated; use ${name}\n`);
    return env[old] || undefined;
  };
  // BIVROTHA_TOKEN matches ctx.ts; BIVROTHA_API_TOKEN stays as a deprecated alias.
  const token =
    env.BIVROTHA_TOKEN ||
    legacy("BIVROTHA_TOKEN", "BIVROTHA_API_TOKEN") ||
    legacy("BIVROTHA_TOKEN", "NET_API_TOKEN");
  const base = opt(args, "--api") ?? legacy("BIVROTHA_API_URL", "NET_API_URL") ?? defaults.base;
  if (!base) throw new Error("set --api <url> or BIVROTHA_API_URL");
  return {
    base,
    token: token ?? defaults.token,
    org: opt(args, "--org") ?? legacy("BIVROTHA_ORG", "NET_ORG") ?? defaults.org,
    http: fetch,
    confirmEnv: opt(args, "--confirm-env"),
  };
}

function varsFrom(args: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const kv of opts(args, "--var")) {
    const i = kv.indexOf("=");
    if (i < 1) throw new Error(`--var ${kv}: expected name=value`);
    out[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return out;
}

/** Live values of drifted resources, as YAML to paste over the file's entries (adopt). */
export function adoptYaml(drifted: Change[]): string {
  const doc: Record<string, Item[]> = {};
  for (const c of drifted) {
    if (!c.live || !c.desired) continue;
    const fs = comparedFields(c.kind, c.desired);
    const item: Record<string, unknown> = { name: c.desired.name };
    if (c.desired.property) item.property = c.desired.property;
    for (const f of fs) item[f] = c.live[f];
    const list = doc[c.kind] ?? [];
    list.push(item as Item);
    doc[c.kind] = list;
  }
  return stringifyYaml(doc);
}

/** Keeps changes matching any `--target kind` or `kind/name` (all of them when none is given). */
export function targeted(changes: Change[], targets: string[]): Change[] {
  if (!targets.length) return changes;
  for (const t of targets) {
    const k = t.split("/")[0] as (typeof KINDS)[number];
    if (!KINDS.includes(k)) throw new Error(`--target ${t}: unknown kind (${KINDS.join(", ")})`);
  }
  return changes.filter((c) => targets.some((t) => t === c.kind || t === `${c.kind}/${c.name}`));
}

/** A saved plan (`plan --out`) is applied only while live state still yields the same digest. */
export function checkSavedPlan(text: string, digest: string): void {
  const saved = (JSON.parse(text) as { digest?: unknown }).digest;
  if (typeof saved !== "string") throw new Error("--plan: not a saved plan file (no digest)");
  if (saved !== digest)
    throw new Error(
      "--plan: saved plan is stale (config or live state changed since it was made); plan again",
    );
}

/** File, env and targets a saved plan was made with, for those the apply command line leaves out. */
export function savedPlanArgs(text: string, args: string[]): string[] {
  const s = JSON.parse(text) as { file?: unknown; env?: unknown; targets?: unknown };
  const out: string[] = [];
  if (!positional(args) && typeof s.file === "string") out.push(s.file);
  if (!opt(args, "--env") && typeof s.env === "string") out.push("--env", s.env);
  if (!opts(args, "--target").length && Array.isArray(s.targets))
    for (const t of s.targets) if (typeof t === "string") out.push("--target", t);
  return out;
}

export function formatMarkdown(
  changes: Change[],
  o: { digest: string; approval?: string | undefined; env?: string | undefined },
): string {
  const head = `### Bivrotha plan${o.env ? ` (${o.env})` : ""}\n\n`;
  if (!changes.length) return `${head}No changes. Live state matches config.\n`;
  const sym = { create: "+", update: "~", delete: "-" };
  const rows = changes.map((c) => {
    const fields = Object.keys(c.fields ?? {}).join(", ") || "-";
    const drift = c.drift ? "**edited outside config**" : "";
    return `| \`${sym[c.op]}\` ${c.op} | \`${c.kind}/${c.name}\` | ${fields} | ${drift} |`;
  });
  const n = (op: string) => changes.filter((c) => c.op === op).length;
  const total = `**${n("create")}** to create, **${n("update")}** to update, **${n("delete")}** to delete.`;
  return [
    `${head}| | resource | fields | drift |\n|---|---|---|---|\n${rows.join("\n")}\n`,
    total,
    ...(o.approval ? [o.approval] : []),
    `<sub>plan digest \`${o.digest.slice(0, 12)}\`; secret values are never shown</sub>\n`,
  ].join("\n\n");
}

async function prepare(args: string[], file: string, defaults: Partial<Api> = {}) {
  const api = apiFrom(args, process.env, defaults);
  const env = opt(args, "--env");
  const desired = await loadConfig(file, { env, vars: varsFrom(args) });
  const state = await fetchState(api);
  const { changes: all, desired: resolved } = await planWithState(
    api,
    desired,
    args.includes("--prune"),
    state,
  );
  const onDrift = opt(args, "--on-drift") ?? "overwrite";
  if (!["overwrite", "adopt", "fail"].includes(onDrift))
    throw new Error("--on-drift must be overwrite, adopt or fail");
  const drifted = all.filter((c) => c.drift);
  const changes = targeted(
    onDrift === "adopt" ? all.filter((c) => !c.drift) : all,
    opts(args, "--target"),
  );
  const policy = await fetchPolicy(api);
  const sens = policy.requireApproval ? sensitive(policy, changes) : [];
  const digest = planDigest(changes);
  return { api, env, resolved, changes, drifted, onDrift, sens, digest };
}

export async function runConfig(
  cmd: string,
  argv: string[],
  io: IO,
  defaults: Partial<Api> = {},
): Promise<number> {
  if (cmd === "approval") return approval(argv, io, defaults);
  const saved = cmd === "apply" ? opt(argv, "--plan") : undefined;
  const savedText = saved ? readFileSync(saved, "utf8") : undefined;
  const rest = savedText ? [...argv, ...savedPlanArgs(savedText, argv)] : argv;
  const file = positional(rest);
  if (!file) throw new Error(`usage: bivrotha ${cmd} <config.yaml> --api <url>`);
  const p = await prepare(rest, file, defaults);
  if (savedText) checkSavedPlan(savedText, p.digest);
  const mode = outputMode(parseArgs(rest));
  let approvalNote: string | undefined;
  let approved: { id: string } | null = null;
  if (p.sens.length) {
    const a = await findApproval(p.api, p.digest);
    if (a?.status === "approved") approved = a;
    approvalNote = a
      ? `Approval ${a.status} (${a.id}).`
      : `Needs a second approver: ${p.sens.map((s) => `${s.kind}/${s.name}`).join(", ")}. ` +
        "Run `bivrotha approval request`.";
  }
  const out = opt(rest, "--out");
  if (out && cmd === "plan")
    writeFileSync(
      out,
      `${JSON.stringify(
        {
          version: 1,
          file,
          env: p.env ?? null,
          targets: opts(rest, "--target"),
          digest: p.digest,
          changes: p.changes.map((c) => ({ op: c.op, kind: c.kind, name: c.name })),
        },
        null,
        2,
      )}\n`,
    );
  // What the changes would do beyond the diff (the events a retention policy would delete).
  const notes = await planNotes(p.api, p.changes);
  const md = opt(rest, "--markdown");
  if (md)
    writeFileSync(
      md,
      formatMarkdown(p.changes, { digest: p.digest, approval: approvalNote, env: p.env }),
    );
  if (mode === "csv")
    io.out(
      render(
        p.changes.map(({ desired: _d, live: _l, ...c }) => c),
        mode,
      ),
    );
  else if (mode !== "table")
    io.out(
      render(
        {
          digest: p.digest,
          changes: p.changes.map(({ desired: _d, live: _l, ...c }) => c),
          drifted: p.drifted.map((c) => `${c.kind}/${c.name}`),
          approval: p.sens.length
            ? { required: true, id: approved?.id ?? null }
            : { required: false },
          ...(notes.length ? { notes } : {}),
        },
        mode,
      ),
    );
  else {
    io.out(formatPlan(p.changes));
    if (notes.length) io.out(`${notes.map((n) => `  ${n}`).join("\n")}\n`);
    if (approvalNote) io.out(`${approvalNote}\n`);
  }
  if (p.drifted.length && p.onDrift === "fail") {
    io.err(`${p.drifted.length} resource(s) edited outside config; refusing (--on-drift fail)\n`);
    return 1;
  }
  if (p.drifted.length && p.onDrift === "adopt")
    io.err(
      `Kept ${p.drifted.length} dashboard edit(s). Paste these live values into your config:\n${adoptYaml(p.drifted)}`,
    );

  if (cmd === "plan") return rest.includes("--detailed-exitcode") && p.changes.length ? 2 : 0;
  // `apply --dry-run` stops here: the plan and its notes are printed, nothing is written.
  if (rest.includes("--dry-run")) return 0;

  if (p.sens.length && !approved) {
    io.err(
      "apply refused: this plan changes sensitive settings and needs an approval for its digest\n",
    );
    return EXIT.APPROVAL;
  }
  if (p.changes.length) {
    if (!rest.includes("--yes") && !rest.includes("-y")) {
      if (!io.confirm) throw new Error("not a terminal: pass --yes to apply without a prompt");
      const del = p.changes.filter((c) => c.op === "delete").length;
      const warn = del ? `, including ${del} DELETION(S) that cannot be undone` : "";
      if (!(await io.confirm(`Apply ${p.changes.length} change(s)${warn}?`))) {
        io.err("aborted, nothing applied\n");
        return 1;
      }
    }
    await applyChanges(approved ? { ...p.api, approvalId: approved.id } : p.api, p.changes);
  }
  const gh = process.env.GITHUB_REPOSITORY;
  await recordState(p.api, {
    desired: p.resolved,
    changes: p.changes,
    source: opt(rest, "--source") ?? (gh ? `${gh}:${file}` : file),
    planDigest: p.digest,
    approvalId: approved?.id,
    locked: !rest.includes("--no-lock"),
  });
  return 0;
}

async function approval(rest: string[], io: IO, defaults: Partial<Api> = {}): Promise<number> {
  const [sub, ...args] = rest;
  if (sub === "request") {
    const file = positional(args);
    if (!file) throw new Error("usage: bivrotha approval request <config.yaml>");
    const p = await prepare(args, file, defaults);
    const mode = outputMode(parseArgs(args));
    if (!p.changes.length) {
      io.out(mode === "table" ? "No changes; nothing to approve.\n" : render({ changes: 0 }, mode));
      return 0;
    }
    const a = await requestApproval(p.api, p.digest, p.changes, opt(args, "--comment") ?? "");
    if (mode !== "table") io.out(render(a, mode));
    else
      io.out(
        `Approval ${a.status}: ${a.id}\nAn approver runs: bivrotha approval approve ${a.id}\n`,
      );
    return 0;
  }
  if ((sub === "approve" || sub === "reject") && args[0]) {
    const a = await decideApproval(
      apiFrom(args, process.env, defaults),
      args[0],
      sub,
      opt(args, "--comment") ?? "",
    );
    const mode = outputMode(parseArgs(args));
    io.out(mode === "table" ? `Approval ${a.id}: ${a.status}\n` : render(a, mode));
    return 0;
  }
  throw new Error(
    "usage: bivrotha approval request <config.yaml> | " +
      "bivrotha approval approve|reject <id> [--comment text]",
  );
}

/** Kinds and whether this CLI can only plan them until the server ships the endpoint. */
export const kindsHelp = () =>
  KINDS.map((k) => {
    const p = adapter(k).pending;
    return `  ${k}${p ? `  (needs ${p})` : ""}`;
  }).join("\n");
