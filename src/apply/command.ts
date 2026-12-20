import { readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { EXIT, parseArgs } from "../args.ts";
import { annotate, githubFormat, outputMode, render } from "../output.ts";
import { type AdoptResult, adoptWrite, displayer, formatAdopted } from "./adopt.ts";
import { planAnnotations, problemAnnotations } from "./annotations.ts";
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
  requestWriteApproval,
  sensitive,
} from "./client.ts";
import { adapter, type Item, KINDS, type Kind } from "./kinds.ts";
import { loadWithOrigins, originOf } from "./load.ts";
import { type Change, comparedFields, formatPlan, planDigest, redactItem } from "./plan.ts";
import { formatProblem, type Problem, validateConfig } from "./validate.ts";
import { formatWarning, planWarnings } from "./warnings.ts";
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
  "--target-file",
  "--out",
  "--plan",
  "--format",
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
    const drift = c.drift ? "**edited outside config**" : "";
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

async function prepare(args: string[], file: string, defaults: Partial<Api> = {}) {
  const api = apiFrom(args, process.env, defaults);
  const env = opt(args, "--env");
  const onDrift = opt(args, "--on-drift") ?? "overwrite";
  if (!["overwrite", "adopt", "fail"].includes(onDrift))
    throw new Error("--on-drift must be overwrite, adopt or fail");
  if (args.includes("--write") && onDrift !== "adopt")
    throw new Error("--write needs --on-drift adopt");
  const lo = { env, vars: varsFrom(args), allowOutside: args.includes("--allow-outside") };
  // the same checks as `bivrotha config validate`, before anything touches the network
  // an item defined in two files stops the load itself (exit 1, both files named)
  const problems = (await validateConfig(file, lo)).filter((p) => p.rule !== "duplicate");
  if (problems.length) throw new InvalidConfig(problems);
  const { config: desired, loaded } = await loadWithOrigins(file, lo);
  const state = await fetchState(api);
  const { changes: all, desired: resolved } = await planWithState(
    api,
    desired,
    args.includes("--prune"),
    state,
  );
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
  const changes = targetedFile(
    targeted(onDrift === "adopt" ? all.filter((c) => !c.drift) : all, opts(args, "--target")),
    fileOf,
    wanted,
  );
  const policy = await fetchPolicy(api);
  const sens = policy.requireApproval ? sensitive(policy, changes) : [];
  const digest = planDigest(changes);
  return {
    api,
    env,
    resolved,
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
): Promise<number> {
  try {
    return await runConfigChecked(cmd, argv, io, defaults);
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
): Promise<number> {
  if (cmd === "approval") return approval(argv, io, defaults);
  const saved = cmd === "apply" ? opt(argv, "--plan") : undefined;
  const savedText = saved ? readFileSync(saved, "utf8") : undefined;
  const rest = savedText ? [...argv, ...savedPlanArgs(savedText, argv)] : argv;
  const file = positional(rest);
  if (!file) throw new Error(`usage: bivrotha ${cmd} <config.yaml> --api <url>`);
  let p = await prepare(rest, file, defaults);
  // --on-drift adopt --write: put the live values into the files, then plan again from them
  let adoption: AdoptResult | undefined;
  const adoptedFrom = p.drifted;
  if (rest.includes("--write") && adoptedFrom.length) {
    adoption = adoptWrite(adoptedFrom, p.loaded, displayer(file));
    if (adoption.files.length) p = await prepare(rest, file, defaults);
  }
  if (savedText) checkSavedPlan(savedText, p.digest);
  const mode = outputMode(parseArgs(rest));
  const github = githubFormat(opt(rest, "--format"));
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
  const notes = await planNotes(p.api, p.changes);
  // AJ-14: names in the audiences this plan writes that match nothing the org has
  const warnings = await planWarnings(p.api, p.changes);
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
        },
        mode,
      ),
    );
  else {
    io.out(formatPlan(p.changes, p.origin));
    if (notes.length) io.out(`${notes.map((n) => `  ${n}`).join("\n")}\n`);
    if (warnings.length) io.out(`${warnings.map(formatWarning).join("\n")}\n`);
    if (approvalNote) io.out(`${approvalNote}\n`);
  }
  if (p.drifted.length && p.onDrift === "fail") {
    io.err(`${p.drifted.length} resource(s) edited outside config; refusing (--on-drift fail)\n`);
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

async function approval(rest: string[], io: IO, defaults: Partial<Api> = {}): Promise<number> {
  const [sub, ...args] = rest;
  if (sub === "request" && (opt(args, "--kind") || opt(args, "--name"))) {
    // a direct write the server refused with approval_required: ask for that one resource
    const kind = opt(args, "--kind");
    const name = opt(args, "--name");
    if (!kind || !name)
      throw new Error(
        "usage: bivrotha approval request --kind <kind> --name <name> [--comment <text>]",
      );
    const a = await requestWriteApproval(
      apiFrom(args, process.env, defaults),
      kind,
      name,
      opt(args, "--comment") ?? "",
    );
    const mode = outputMode(parseArgs(args));
    io.out(
      mode === "table"
        ? `Approval ${a.status}: ${a.id}\nAn approver runs: bivrotha approval approve ${a.id}\n` +
            `Once approved, repeat the write with x-config-approval: ${a.id}\n`
        : render(a, mode),
    );
    return 0;
  }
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
      "bivrotha approval request --kind <kind> --name <name> | " +
      "bivrotha approval approve|reject <id> [--comment text]",
  );
}

/** Kinds and whether this CLI can only plan them until the server ships the endpoint. */
export const kindsHelp = () =>
  KINDS.map((k) => {
    const p = adapter(k).pending;
    return `  ${k}${p ? `  (needs ${p})` : ""}`;
  }).join("\n");
