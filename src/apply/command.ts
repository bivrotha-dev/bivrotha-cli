import { readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { apiBase, EXIT, parseArgs } from "../args.ts";
import { annotate, githubFormat, outputMode, render } from "../output.ts";
import { type AdoptResult, adoptWrite, displayer, formatAdopted } from "./adopt.ts";
import { planAnnotations, problemAnnotations } from "./annotations.ts";
import { approvalDetail, emergencyFrom, expiresInHours, notifiedLine } from "./approval-op-p38.ts";
import {
  type Api,
  ApiError,
  ApplyError,
  type Approval,
  applyChanges,
  call,
  decideApproval,
  fetchPolicy,
  fetchStateRows,
  findApproval,
  foreignNotes,
  planNotes,
  planWithState,
  recordState,
  requestApproval,
  requestWriteApproval,
  sensitive,
} from "./client.ts";
import { groupFlags, planOnly, runGroup } from "./group.ts";
import { adapter, type Item, KINDS, type Kind, rowsOf } from "./kinds.ts";
import { loadWithOrigins, originOf } from "./load.ts";
import {
  type Change,
  type Config,
  comparedFields,
  formatPlan,
  planDigest,
  redactItem,
} from "./plan.ts";
import { dueRotations, formatDue, rotateDue } from "./rotation.ts";
import { formatProblem, type Problem, validateConfig } from "./validate.ts";
import { formatWarning, planWarnings } from "./warnings.ts";
import { stringifyYaml } from "./yaml.ts";

/**
 * `bivrotha plan|apply|approval|drift` (config as code, CFG-1..8). `apply --dry-run` prints the plan
 * and applies nothing. Exit codes (args.ts EXIT): 0 ok, 1 error, 2 changes (--detailed-exitcode) or
 * drift (`drift --exit-code`), 7 approval needed.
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
  "--expires-in",
  "--reason",
  "--target",
  "--target-file",
  "--out",
  "--plan",
  "--format",
  "--resume",
  "--secrets-out",
  "--orgs",
  "--org-group",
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
    base: apiBase(base),
    token: token ?? defaults.token,
    org: opt(args, "--org") ?? legacy("BIVROTHA_ORG", "NET_ORG") ?? defaults.org,
    http: fetch,
    confirmEnv: opt(args, "--confirm-env"),
    purgePreferences: args.includes("--purge-preferences"),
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

/**
 * Live values of drifted resources, as YAML to paste over the file's entries (adopt). Label-keyed
 * kinds (property, connector/sourceKey, email) carry the fields their identity is made of. `only`
 * limits it to the named fields of `kind/name` (what `--write` could not put into the file).
 */
export function adoptYaml(drifted: Change[], only?: Map<string, string[]>): string {
  const doc: Record<string, Item[]> = {};
  for (const c of drifted) {
    if (!c.live || !c.desired) continue;
    const fields = only ? only.get(`${c.kind}/${c.name}`) : undefined;
    if (only && !fields) continue;
    const a = adapter(c.kind);
    const d = c.desired;
    const fs = fields ?? comparedFields(c.kind, d);
    const item: Record<string, unknown> = {};
    if (!(a.label && a.label(d) === d.name)) item.name = d.name;
    if (d.property) item.property = d.property;
    for (const f of identityFields(c.kind, d)) item[f] = d[f];
    for (const f of fs) item[f] = c.live[f];
    const list = doc[c.kind] ?? [];
    list.push(item as Item);
    doc[c.kind] = list;
  }
  return stringifyYaml(doc);
}

/** Fields of an item whose removal changes what the plan keys it by (connector, sourceKey, email...). */
function identityFields(kind: Kind, d: Item): string[] {
  const a = adapter(kind);
  const same = (x: Item) => {
    try {
      return a.key(x) === a.key(d) && (a.label?.(x) ?? "") === (a.label?.(d) ?? "");
    } catch {
      return false;
    }
  };
  return Object.keys(d).filter(
    (f) =>
      f !== "name" &&
      f !== "property" &&
      !(f === "propertyId" && d.property) &&
      !same({ ...d, [f]: undefined } as Item),
  );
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

/**
 * `--property <id|name>`: only the changes of that property's resources. Org-wide kinds are left
 * out. `names` are the property's id and names (from `propertyNames`); an item matches by either.
 */
export function forProperty(changes: Change[], names: ReadonlySet<string>): Change[] {
  return changes.filter((c) => {
    if (!adapter(c.kind).property) return false;
    const i = (c.desired ?? c.live ?? {}) as Record<string, unknown>;
    return [i.propertyId, i.property].some((v) => typeof v === "string" && names.has(v));
  });
}

/** The id, name and domains by which one property is known, for a ref given by id, name or domain. */
export async function propertyNames(api: Api, ref: string): Promise<Set<string>> {
  const rows = rowsOf(await call(api, "GET", "properties"));
  const row = rows.find(
    (p) => p.id === ref || p.name === ref || (Array.isArray(p.domains) && p.domains.includes(ref)),
  );
  if (!row) throw new Error(`--property ${ref}: no such property in this org`);
  return new Set([ref, String(row.id), ...(typeof row.name === "string" ? [row.name] : [])]);
}

/** Keeps the changes of items defined in one file of an include tree (`--target-file`). */
export function targetedFile(
  changes: Change[],
  origin: (c: Change) => string | undefined,
  wanted: string | undefined,
): Change[] {
  return wanted === undefined ? changes : changes.filter((c) => origin(c) === wanted);
}

/** The config failed `config validate`; plan and apply stop before they touch the network. */
class InvalidConfig extends Error {
  readonly problems: Problem[];
  constructor(problems: Problem[]) {
    super(`${problems.length} problem(s) in the config`);
    this.problems = problems;
  }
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
  const s = JSON.parse(text) as {
    file?: unknown;
    env?: unknown;
    targets?: unknown;
    targetFile?: unknown;
  };
  const out: string[] = [];
  if (!positional(args) && typeof s.file === "string") out.push(s.file);
  if (!opt(args, "--env") && typeof s.env === "string") out.push("--env", s.env);
  if (!opts(args, "--target").length && Array.isArray(s.targets))
    for (const t of s.targets) if (typeof t === "string") out.push("--target", t);
  if (!opt(args, "--target-file") && typeof s.targetFile === "string")
    out.push("--target-file", s.targetFile);
  return out;
}

export function formatMarkdown(
  changes: Change[],
  o: {
    digest: string;
    approval?: string | undefined;
    env?: string | undefined;
    /** The file an item came from, when it is not the root file. */
    origin?: ((c: Change) => string | undefined) | undefined;
  },
): string {
  const head = `### Bivrotha plan${o.env ? ` (${o.env})` : ""}\n\n`;
  if (!changes.length) return `${head}No changes. Live state matches config.\n`;
  const sym = { create: "+", update: "~", delete: "-" };
  const rows = changes.map((c) => {
    const fields = Object.keys(c.fields ?? {}).join(", ") || "-";
    const drift = c.drift
      ? `**edited outside config**${c.driftBy ? ` by ${c.driftBy}` : ""}${c.driftAt ? ` at ${c.driftAt}` : ""}`
      : "";
    const file = o.origin?.(c);
    return `| \`${sym[c.op]}\` ${c.op} | \`${c.kind}/${c.name}\`${file ? ` (${file})` : ""} | ${fields} | ${drift} |`;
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

/**
 * `interactive`: there is a terminal to confirm on. Without a terminal an apply that would write
 * refuses resources edited outside config unless `--on-drift` says what to do (DX-68).
 */
async function prepare(
  args: string[],
  file: string,
  defaults: Partial<Api> = {},
  interactive = true,
  orgName?: string,
) {
  const api = apiFrom(args, process.env, defaults);
  const env = opt(args, "--env");
  const onDrift = opt(args, "--on-drift") ?? (interactive ? "overwrite" : "fail");
  if (!["overwrite", "adopt", "fail"].includes(onDrift))
    throw new Error("--on-drift must be overwrite, adopt or fail");
  if (args.includes("--write") && onDrift !== "adopt")
    throw new Error("--write needs --on-drift adopt");
  const lo = {
    env,
    vars: varsFrom(args),
    allowOutside: args.includes("--allow-outside"),
    // OP-101: the file's `orgs:` block of this org adds its variables
    ...(api.org ? { org: { id: api.org, name: orgName } } : {}),
  };
  // the same checks as `bivrotha config validate`, before anything touches the network
  // an item defined in two files stops the load itself (exit 1, both files named)
  const problems = (await validateConfig(file, lo)).filter((p) => p.rule !== "duplicate");
  if (problems.length) throw new InvalidConfig(problems);
  const { config: desired, loaded } = await loadWithOrigins(file, lo);
  const { state, foreign, marks } = await fetchStateRows(api);
  const {
    changes: all,
    desired: resolved,
    live,
  } = await planWithState(api, desired, args.includes("--prune"), state);
  // OP-30: name who edited a drifted resource and when, as the server recorded it
  for (const c of all) {
    const item = (c.desired ?? c.live ?? { name: c.name }) as Item;
    const m = c.drift ? marks.get(`${c.kind}/${adapter(c.kind).key(item)}`) : undefined;
    if (m?.by) c.driftBy = m.by;
    if (m?.at) c.driftAt = m.at;
  }
  const rootRel = (loaded.parts[0] as { rel: string }).rel;
  // the file an item is defined in, only when it is not the root file
  const origin = (c: Change) => {
    const f = originOf(loaded.origins, c.kind, (c.desired ?? {}) as Item);
    return f && f !== rootRel ? f : undefined;
  };
  const fileOf = (c: Change) => originOf(loaded.origins, c.kind, (c.desired ?? {}) as Item);
  const drifted = all.filter((c) => c.drift);
  const targetFile = opt(args, "--target-file");
  let wanted: string | undefined;
  if (targetFile !== undefined) {
    const root = dirname(resolve(file));
    wanted = relative(root, resolve(targetFile)).split("\\").join("/");
    if (!loaded.parts.some((p) => p.rel === wanted))
      throw new Error(
        `--target-file ${targetFile}: not part of this config (files: ${loaded.parts.map((p) => p.rel).join(", ")})`,
      );
  }
  const scope = opt(args, "--property");
  const inScope = scope ? forProperty(all, await propertyNames(api, scope)) : all;
  const changes = targetedFile(
    targeted(
      onDrift === "adopt" ? inScope.filter((c) => !c.drift) : inScope,
      opts(args, "--target"),
    ),
    fileOf,
    wanted,
  );
  const policy = await fetchPolicy(api);
  const sens = policy.requireApproval ? sensitive(policy, changes) : [];
  const digest = planDigest(changes);
  return {
    foreign: foreignNotes(resolved, foreign),
    api,
    env,
    resolved,
    live,
    changes,
    drifted,
    onDrift,
    sens,
    digest,
    loaded,
    origin,
    targetFile,
  };
}

export async function runConfig(
  cmd: string,
  argv: string[],
  io: IO,
  defaults: Partial<Api> = {},
  orgName?: string,
): Promise<number> {
  // OP-101: --org-group <parentId> or --orgs <id,id> runs this once per org
  const group = cmd === "plan" || cmd === "apply" ? groupFlags(argv) : null;
  if (group)
    return runGroup(cmd, argv, group, {
      api: apiFrom(argv, process.env, defaults),
      out: (s) => io.out(s),
      err: (s) => io.err(s),
      run: (c, a, org) => runConfig(c, a, io, defaults, org.name),
    });
  try {
    return await runConfigChecked(cmd, argv, io, defaults, orgName);
  } catch (e) {
    if (!(e instanceof InvalidConfig)) throw e;
    const root = positional(argv);
    if (root && githubFormat(opt(argv, "--format")))
      io.out(annotate(problemAnnotations(e.problems, root)));
    for (const p of e.problems) io.err(`${formatProblem(p)}\n`);
    io.err(
      `${e.problems.length} problem(s); nothing was planned or applied (bivrotha config validate lists them)\n`,
    );
    return EXIT.INVALID;
  }
}

async function runConfigChecked(
  cmd: string,
  argv: string[],
  io: IO,
  defaults: Partial<Api> = {},
  orgName?: string,
): Promise<number> {
  if (cmd === "approval") return approval(argv, io, defaults);
  if (cmd === "drift") return drift(argv, io, defaults);
  if (cmd === "apply" && planOnly(argv))
    throw new Error(
      "--plan <file> applies a saved plan; with --org-group or --orgs a bare --plan prints one plan per org",
    );
  const saved = cmd === "apply" ? opt(argv, "--plan") : undefined;
  const savedText = saved ? readFileSync(saved, "utf8") : undefined;
  const rest = savedText ? [...argv, ...savedPlanArgs(savedText, argv)] : argv;
  const file = positional(rest);
  if (!file) throw new Error(`usage: bivrotha ${cmd} <config.yaml> --api <url>`);
  const resume = cmd === "apply" ? opt(rest, "--resume") : undefined;
  if (resume !== undefined && !/^[0-9a-f]{64}$/.test(resume))
    throw new Error("--resume: expected the plan digest the failed apply printed (64 hex digits)");
  // a plan that writes needs a terminal to confirm drift on, else --on-drift must say what to do
  const interactive = cmd !== "apply" || Boolean(io.confirm) || rest.includes("--dry-run");
  const rotate = cmd === "apply" && rest.includes("--rotate-due");
  const secretsOut = opt(rest, "--secrets-out");
  if (rotate && !secretsOut)
    throw new Error(
      "--rotate-due needs --secrets-out <file>: the new secrets are shown once and go to that file (mode 0600); - writes them to stdout",
    );
  if (secretsOut && !rotate) throw new Error("--secrets-out belongs to apply --rotate-due");
  // OP-29: `--emergency --reason <why>` writes a refused sensitive change at once, to be reviewed
  const emergency = cmd === "apply" ? emergencyFrom(rest, opt(rest, "--reason")) : undefined;
  let p = await prepare(rest, file, defaults, interactive, orgName);
  if (emergency) p = { ...p, api: { ...p.api, emergency } };
  // --on-drift adopt --write: put the live values into the files, then plan again from them
  let adoption: AdoptResult | undefined;
  const adoptedFrom = p.drifted;
  if (rest.includes("--write") && adoptedFrom.length) {
    adoption = adoptWrite(adoptedFrom, p.loaded, displayer(file));
    if (adoption.files.length) {
      p = await prepare(rest, file, defaults, interactive, orgName);
      if (emergency) p = { ...p, api: { ...p.api, emergency } };
    }
  }
  // a resumed apply may differ from the plan it was saved with: it is the rest of it
  if (savedText && !(resume && savedDigest(savedText) === resume))
    checkSavedPlan(savedText, p.digest);
  const mode = outputMode(parseArgs(rest));
  const github = githubFormat(opt(rest, "--format"));
  let approvalNote: string | undefined;
  let approved: { id: string } | null = null;
  if (p.sens.length) {
    // a resumed apply, like a plain re-run after a failure, is the rest of an approved plan
    const a = await findApproval(p.api, resume ?? p.digest, p.sens);
    if (a?.status === "approved") approved = a;
    approvalNote = a
      ? `Approval ${a.status} (${a.id}).${a.status === "expired" ? " It lapsed: run `bivrotha approval request` again." : ""}`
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
          schemaVersion: 1,
          file,
          env: p.env ?? null,
          targets: opts(rest, "--target"),
          ...(p.targetFile ? { targetFile: p.targetFile } : {}),
          digest: p.digest,
          changes: p.changes.map((c) => ({ op: c.op, kind: c.kind, name: c.name })),
        },
        null,
        2,
      )}\n`,
    );
  // What the changes would do beyond the diff (the events a retention policy would delete).
  // DX-71: items the file defines that Terraform or Pulumi manages
  const notes = [...(await planNotes(p.api, p.changes)), ...p.foreign];
  // AJ-14: names in the audiences this plan writes that match nothing the org has
  const warnings = await planWarnings(p.api, p.changes);
  // DX-67: keys whose `rotateEveryDays` has passed
  const due = dueRotations(p.resolved.keys, p.live.keys);
  const md = opt(rest, "--markdown");
  if (md)
    writeFileSync(
      md,
      formatMarkdown(p.changes, {
        digest: p.digest,
        approval: approvalNote,
        env: p.env,
        origin: p.origin,
      }),
    );
  if (github) {
    io.out(annotate(planAnnotations(p.changes, p.loaded, file)));
    if (approvalNote) io.err(`${approvalNote}\n`);
  } else if (mode === "csv")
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
          schemaVersion: 1,
          digest: p.digest,
          changes: p.changes.map(({ desired: d, live: _l, ...c }) => {
            const file = p.origin({ desired: d, ...c } as Change);
            // a created item has no field diff: show what will be written, secrets hidden
            return {
              ...c,
              ...(c.op === "create" && d ? { desired: redactItem(d) } : {}),
              ...(file ? { file } : {}),
            };
          }),
          drifted: (adoption ? adoptedFrom : p.drifted).map((c) => `${c.kind}/${c.name}`),
          ...(adoption
            ? {
                adopted: adoption.adopted,
                skipped: adoption.skipped,
                notAdopted: adoption.notAdopted,
              }
            : {}),
          approval: p.sens.length
            ? { required: true, id: approved?.id ?? null }
            : { required: false },
          ...(notes.length ? { notes } : {}),
          ...(warnings.length ? { warnings } : {}),
          ...(due.length ? { rotationDue: due } : {}),
        },
        mode,
      ),
    );
  else {
    io.out(formatPlan(p.changes, p.origin));
    if (notes.length) io.out(`${notes.map((n) => `  ${n}`).join("\n")}\n`);
    if (warnings.length) io.out(`${warnings.map(formatWarning).join("\n")}\n`);
    if (due.length) io.out(`${formatDue(due)}\n`);
    if (approvalNote) io.out(`${approvalNote}\n`);
  }
  if (p.drifted.length && p.onDrift === "fail") {
    io.err(
      `${p.drifted.length} resource(s) edited outside config: ${p.drifted.map((c) => `${c.kind}/${c.name}${c.driftBy ? ` (by ${c.driftBy})` : ""}`).join(", ")}\n` +
        "refusing (--on-drift fail); use --on-drift overwrite to replace the edits with the file, " +
        "or --on-drift adopt to keep them and copy them into the file\n",
    );
    return 1;
  }
  if (adoption) reportAdoption(adoption, adoptedFrom, io);
  else if (p.drifted.length && p.onDrift === "adopt")
    io.err(
      `Kept ${p.drifted.length} dashboard edit(s). Paste these live values into your config:\n${adoptYaml(p.drifted)}`,
    );

  // --fail-on-warnings: a name that matches nothing fails the run like an invalid config (5)
  if (warnings.length && rest.includes("--fail-on-warnings")) {
    io.err(`${warnings.length} warning(s); failing because of --fail-on-warnings\n`);
    return EXIT.INVALID;
  }
  if (cmd === "plan") return rest.includes("--detailed-exitcode") && p.changes.length ? 2 : 0;
  // `apply --dry-run` stops here: the plan and its notes are printed, nothing is written.
  if (rest.includes("--dry-run")) return 0;

  if (p.sens.length && !approved && !emergency) {
    io.err(
      "apply refused: this plan changes sensitive settings and needs an approval for its digest\n",
    );
    return EXIT.APPROVAL;
  }
  if (resume) await checkResume(p, resume, savedText);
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
  }
  const gh = process.env.GITHUB_REPOSITORY;
  const source = opt(rest, "--source") ?? (gh ? `${gh}:${file}` : file);
  const locked = !rest.includes("--no-lock");
  if (p.changes.length) {
    try {
      await applyChanges(
        { ...p.api, ...(approved ? { approvalId: approved.id } : {}), applyDigest: p.digest },
        p.changes,
        { atomic: rest.includes("--atomic") },
      );
    } catch (e) {
      if (!(e instanceof ApplyError)) throw e;
      return reportPartial(e, {
        p,
        io,
        mode,
        source,
        locked,
        approvedId: approved?.id,
        resumeCmd: resumeCommand(rest, file),
      });
    }
  }
  await recordState(p.api, {
    desired: p.resolved,
    changes: p.changes,
    source,
    planDigest: resume ?? p.digest,
    approvalId: approved?.id,
    locked,
  });
  if (rotate && due.length) {
    const wrote =
      secretsOut === "-"
        ? { write: (line: string) => io.out(line) }
        : { file: secretsOut as string };
    const done = await rotateDue(
      { ...p.api, ...(approved ? { approvalId: approved.id } : {}), applyDigest: p.digest },
      due,
      wrote,
    );
    // never the secret: the key's name and ids only
    io.err(
      `rotated ${done.length} key(s): ${done.map((k) => `keys/${k.name}`).join(", ")}; ` +
        `the new secrets are ${secretsOut === "-" ? "above" : `in ${secretsOut}`}\n`,
    );
  }
  return 0;
}

const savedDigest = (text: string) => (JSON.parse(text) as { digest?: unknown }).digest;

/**
 * `--resume <digest>`: what is left to apply must be part of the plan that failed (DX-69), taken
 * from its approval, else from the saved plan file; with neither there is nothing to compare with.
 */
async function checkResume(
  p: { api: Api; changes: Change[] },
  digest: string,
  savedText: string | undefined,
): Promise<void> {
  let original: { op: string; kind: string; name: string }[] | undefined;
  const a = await findApproval(p.api, digest);
  if (a?.summary) original = a.summary;
  else if (savedText && savedDigest(savedText) === digest)
    original = (JSON.parse(savedText) as { changes?: { op: string; kind: string; name: string }[] })
      .changes;
  if (!original) return; // nothing to compare with
  const extra = p.changes.filter(
    (c) => !original?.some((o) => o.op === c.op && o.kind === c.kind && o.name === c.name),
  );
  if (extra.length)
    throw new Error(
      `--resume: ${extra.map((c) => `${c.op} ${c.kind}/${c.name}`).join(", ")} ` +
        `${extra.length === 1 ? "is" : "are"} not part of plan ${digest.slice(0, 12)}; plan again and apply without --resume`,
    );
}

/** `bivrotha apply <file> [--env e] ... --resume <digest>`: the flags that shape the plan, not --yes. */
function resumeCommand(rest: string[], file: string): (digest: string) => string {
  const keep: string[] = [];
  const FLAGS = ["--prune", "--no-lock", "--allow-outside", "--atomic", "--emergency"];
  const VALUES = [
    "--env",
    "--var",
    "--target",
    "--target-file",
    "--on-drift",
    "--source",
    "--confirm-env",
    "--reason",
  ];
  for (const [i, a] of rest.entries()) {
    if (FLAGS.includes(a)) keep.push(a);
    else if (VALUES.includes(a) && rest[i + 1] !== undefined) keep.push(a, rest[i + 1] as string);
  }
  return (digest) => ["bivrotha apply", file, ...keep, "--resume", digest].join(" ");
}

/**
 * An apply that stopped partway (DX-Q6, DX-69): nothing is rolled back, so the state PUT records
 * what succeeded (`partial`, the approval stays open), then the report says what was applied, what
 * failed and what was not tried, and the command that continues. Exit 1.
 */
async function reportPartial(
  e: ApplyError,
  o: {
    p: { api: Api; resolved: Config; changes: Change[]; digest: string };
    io: IO;
    mode: ReturnType<typeof outputMode>;
    source: string;
    locked: boolean;
    approvedId: string | undefined;
    resumeCmd: (digest: string) => string;
  },
): Promise<number> {
  // the failed and untried items keep the state they had: their digests are left out of the put
  const open = new Set(
    [e.failed, ...e.pending].filter((c) => c.op !== "delete").map((c) => `${c.kind}/${c.name}`),
  );
  // the plan names an item without `name` by its kind's label (plan.ts), so the filter does too
  const nameOf = (k: string, i: Item) =>
    typeof i.name === "string" && i.name ? i.name : adapter(k as Kind).label?.(i);
  const desired = Object.fromEntries(
    Object.entries(o.p.resolved).map(([k, items]) => [
      k,
      items?.filter((i) => !open.has(`${k}/${nameOf(k, i)}`)),
    ]),
  ) as Config;
  let stateError: string | undefined;
  try {
    await recordState(o.p.api, {
      desired,
      changes: e.done,
      source: o.source,
      planDigest: o.p.digest,
      approvalId: o.approvedId,
      locked: o.locked,
      partial: true,
    });
  } catch (x) {
    stateError = x instanceof Error ? x.message : String(x);
  }
  const cause = e.cause;
  const status = cause instanceof ApiError ? cause.status : null;
  const code = cause instanceof ApiError ? (cause.code ?? null) : null;
  const name = (c: Change) => `${c.kind}/${c.name}`;
  if (o.mode !== "table") {
    o.io.out(
      render(
        {
          applied: e.done.map((c) => ({ op: c.op, kind: c.kind, name: c.name })),
          failed: { kind: e.failed.kind, name: e.failed.name, status, code, message: e.message },
          pending: e.pending.map((c) => ({ op: c.op, kind: c.kind, name: c.name })),
          resume: { digest: o.p.digest },
          ...(stateError ? { stateError } : {}),
        },
        o.mode,
      ),
    );
  } else {
    const sym = { create: "+", update: "~", delete: "-" };
    const lines = (cs: Change[]) => cs.map((c) => `  ${sym[c.op]} ${name(c)}\n`).join("");
    o.io.err(
      `applied ${e.done.length} of ${o.p.changes.length}; failed at ${name(e.failed)} (${e.message}); not attempted: ${e.pending.length}\n` +
        (e.done.length ? `applied:\n${lines(e.done)}` : "") +
        `failed:\n${lines([e.failed])}` +
        (e.pending.length ? `not attempted:\n${lines(e.pending)}` : "") +
        "Nothing was rolled back: what is applied stays applied" +
        (stateError ? "" : " and is recorded in state") +
        `.\nResume: ${o.resumeCmd(o.p.digest)}\n`,
    );
  }
  if (stateError) o.io.err(`state not recorded: ${stateError}\n`);
  return 1;
}

/** What `--write` did: the fields written, and the edits that stay for the user to place by hand. */
function reportAdoption(r: AdoptResult, drifted: Change[], io: IO): void {
  io.err(formatAdopted(r));
  for (const n of r.notAdopted) io.err(`not adopted: ${n.reason}\n`);
  if (!r.skipped.length) return;
  const only = new Map<string, string[]>();
  for (const x of r.skipped) {
    const k = `${x.kind}/${x.name}`;
    only.set(k, [...(only.get(k) ?? []), x.field]);
  }
  const why = r.skipped.map((x) => `  ${x.kind}/${x.name}.${x.field}: ${x.reason}`).join("\n");
  io.err(
    `Kept ${r.skipped.length} dashboard edit(s) that could not be written to a file:\n${why}\nPaste these live values by hand:\n${adoptYaml(drifted, only)}`,
  );
}

/** A row of `GET /config/drift`: a managed resource someone edited outside the file. */
interface Marked {
  kind: string;
  name: string;
  source?: string;
  editedAt?: string | null;
  editedBy?: string | null;
  editedVia?: string | null;
}

/** Every page of `GET /config/drift`; an older server (404) has none. */
export async function fetchDrift(api: Api): Promise<Marked[]> {
  const out: Marked[] = [];
  let cursor = "";
  for (;;) {
    let page: unknown;
    try {
      page = await call(api, "GET", `config/drift?limit=100${cursor}`);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return out;
      throw e;
    }
    out.push(...(rowsOf(page) as unknown as Marked[]));
    const next = (page as { nextCursor?: unknown } | null)?.nextCursor;
    if (typeof next !== "string" || !next) return out;
    cursor = `&cursor=${encodeURIComponent(next)}`;
  }
}

/**
 * `bivrotha drift [<config.yaml>] [--env e] [--exit-code] [--json]` (DX-68). Without a file: what the
 * server marked (`GET /config/drift`). With a file: those, plus the resources whose live value no
 * longer matches what the last apply wrote (which also finds edits made before the server marked
 * them). `--exit-code` exits 2 when there is any.
 */
async function drift(rest: string[], io: IO, defaults: Partial<Api> = {}): Promise<number> {
  const file = positional(rest);
  const marked = new Map<string, Marked>();
  const via = new Map<string, string[]>();
  const add = (m: Marked, from: string) => {
    const k = `${m.kind}/${m.name}`;
    marked.set(k, { ...marked.get(k), ...m });
    via.set(k, [...(via.get(k) ?? []), from]);
  };
  let api: Api;
  if (file) {
    // the plan decides nothing here: any --on-drift is fine, none is needed
    const p = await prepare([...rest, "--on-drift", "overwrite"], file, defaults);
    api = p.api;
    for (const m of await fetchDrift(api)) add(m, "server");
    for (const c of p.drifted) add({ kind: c.kind, name: c.name }, "plan");
  } else {
    api = apiFrom(rest, process.env, defaults);
    for (const m of await fetchDrift(api)) add(m, "server");
  }
  const items = [...marked.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, m]) => ({ ...m, found: via.get(k) }));
  const mode = outputMode(parseArgs(rest));
  if (mode !== "table")
    io.out(
      render(
        { schemaVersion: 1, drifted: items.map((i) => ({ ...i, found: i.found?.join("+") })) },
        mode,
      ),
    );
  else if (!items.length) io.out("No resource was edited outside config.\n");
  else
    io.out(
      `${items
        .map(
          (i) =>
            `${i.kind}/${i.name}  edited outside config${i.editedBy ? ` by ${i.editedBy}` : ""}${
              i.editedVia ? ` (${i.editedVia})` : ""
            }${i.editedAt ? ` at ${i.editedAt}` : ""}${i.source ? `  [${i.source}]` : ""}`,
        )
        .join(
          "\n",
        )}\n\n${items.length} resource(s) edited outside config. \`bivrotha apply\` overwrites the edits; ` +
        "`--on-drift adopt` keeps them.\n",
    );
  return rest.includes("--exit-code") && items.length ? EXIT.USAGE : 0;
}

async function approval(rest: string[], io: IO, defaults: Partial<Api> = {}): Promise<number> {
  const [sub, ...args] = rest;
  // OP-29: `--expires-in 48h` says how long a new request stays open
  const expiresIn = opt(args, "--expires-in");
  const hours = expiresIn === undefined ? undefined : expiresInHours(expiresIn);
  const shown = (a: Approval) => {
    const sent = notifiedLine(a);
    return `${approvalDetail(a)}\n${sent ? `${sent}\n` : ""}`;
  };
  if (sub === "request" && (opt(args, "--kind") || opt(args, "--name"))) {
    // a direct write the server refused with approval_required: ask for that one resource
    const kind = opt(args, "--kind");
    const name = opt(args, "--name");
    if (!kind || !name)
      throw new Error(
        "usage: bivrotha approval request --kind <kind> --name <name> [--comment <text>] [--expires-in 48h]",
      );
    const a = await requestWriteApproval(
      apiFrom(args, process.env, defaults),
      kind,
      name,
      opt(args, "--comment") ?? "",
      hours,
    );
    const mode = outputMode(parseArgs(args));
    io.out(
      mode === "table"
        ? `${shown(a)}An approver runs: bivrotha approval approve ${a.id}\n` +
            `Once approved, repeat the write with x-config-approval: ${a.id}\n`
        : render(a, mode),
    );
    return 0;
  }
  if (sub === "request") {
    const file = positional(args);
    if (!file) throw new Error("usage: bivrotha approval request <config.yaml> [--expires-in 48h]");
    const p = await prepare(args, file, defaults);
    const mode = outputMode(parseArgs(args));
    if (!p.changes.length) {
      io.out(mode === "table" ? "No changes; nothing to approve.\n" : render({ changes: 0 }, mode));
      return 0;
    }
    const a = await requestApproval(
      p.api,
      p.digest,
      p.changes,
      opt(args, "--comment") ?? "",
      hours,
    );
    if (mode !== "table") io.out(render(a, mode));
    else io.out(`${shown(a)}An approver runs: bivrotha approval approve ${a.id}\n`);
    return 0;
  }
  if ((sub === "approve" || sub === "reject" || sub === "review") && args[0]) {
    // `review` closes an emergency write that another approver made (OP-29)
    const a = await decideApproval(
      apiFrom(args, process.env, defaults),
      args[0],
      sub,
      opt(args, "--comment") ?? "",
    );
    const mode = outputMode(parseArgs(args));
    io.out(mode === "table" ? shown(a) : render(a, mode));
    return 0;
  }
  throw new Error(
    "usage: bivrotha approval request <config.yaml> [--expires-in 48h] | " +
      "bivrotha approval request --kind <kind> --name <name> [--expires-in 48h] | " +
      "bivrotha approval approve|reject|review <id> [--comment text]",
  );
}

/** Kinds and whether this CLI can only plan them until the server ships the endpoint. */
export const kindsHelp = () =>
  KINDS.map((k) => {
    const p = adapter(k).pending;
    return `  ${k}${p ? `  (needs ${p})` : ""}`;
  }).join("\n");
