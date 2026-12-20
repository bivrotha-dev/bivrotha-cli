import { EXIT } from "../args.ts";
import { type Api, ApiError, call } from "./client.ts";
import { rowsOf } from "./kinds/_lib.ts";

/**
 * Config applied to many orgs (OP-101): `bivrotha plan|apply <file> --org-group <parentId>` or
 * `--orgs <id,id>` runs the single-org plan or apply once per org, each with that org's `orgs:`
 * variables, its own approval policy and its own drift check. `--plan` alone (no saved-plan file)
 * prints one plan per org and applies nothing.
 */

/** One org of a group run. */
export interface GroupOrg {
  orgId: string;
  name: string;
}

export interface GroupFlags {
  orgs: string[];
  orgGroup: string | undefined;
}

const flagValue = (argv: string[], name: string) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};

/** The group flags of a command line; null when it is for one org. */
export function groupFlags(argv: string[]): GroupFlags | null {
  const list = flagValue(argv, "--orgs");
  const orgGroup = flagValue(argv, "--org-group");
  if (list === undefined && orgGroup === undefined) return null;
  if (list !== undefined && orgGroup !== undefined)
    throw new Error("--orgs and --org-group are alternatives: give one of them");
  const orgs = (list ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (list !== undefined && !orgs.length) throw new Error("--orgs: expected org ids, id,id");
  return { orgs, orgGroup };
}

/** `--plan` with no file after it: the plans only. */
export const planOnly = (argv: string[]) => {
  const i = argv.indexOf("--plan");
  return i >= 0 && (argv[i + 1] === undefined || argv[i + 1]?.startsWith("-"));
};

const SUFFIXED = ["--out", "--markdown"];

/** `file.md` -> `file.<orgId>.md`, so each org's plan keeps its own file. */
const perOrgFile = (path: string, orgId: string) => {
  const dot = path.lastIndexOf(".");
  return dot > path.lastIndexOf("/") + 1
    ? `${path.slice(0, dot)}.${orgId}${path.slice(dot)}`
    : `${path}.${orgId}`;
};

/**
 * The command line for one org: the group flags and a bare `--plan` are dropped, `--org` names the
 * org, and a plan-only run of `apply` becomes `apply --dry-run`.
 */
export function argvForOrg(cmd: string, argv: string[], orgId: string): string[] {
  const out: string[] = [];
  const only = planOnly(argv);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] as string;
    if (a === "--orgs" || a === "--org-group" || a === "--org") {
      i++;
      continue;
    }
    if (a === "--plan" && only) continue;
    out.push(a);
    if (SUFFIXED.includes(a) && argv[i + 1] !== undefined) {
      out.push(perOrgFile(argv[i + 1] as string, orgId));
      i++;
    }
  }
  out.push("--org", orgId);
  if (only && cmd === "apply" && !out.includes("--dry-run")) out.push("--dry-run");
  return out;
}

const groupApi = (api: Api): Api => ({ ...api, org: undefined });

/** The orgs of a run: a parent's children (the server says which the caller may write), or those named. */
export async function groupOrgs(
  api: Api,
  f: GroupFlags,
  note: (s: string) => void,
): Promise<{ parent: string | undefined; orgs: GroupOrg[]; refused: number }> {
  if (f.orgGroup !== undefined) {
    const r = (await call(
      groupApi(api),
      "POST",
      `config/apply?orgGroup=${encodeURIComponent(f.orgGroup)}`,
      {},
    )) as { orgs?: { orgId: string; displayName?: string; status: string }[] } | null;
    const all = r?.orgs ?? [];
    const ready = all.filter((o) => o.status === "ready");
    for (const o of all.filter((x) => x.status !== "ready"))
      note(`skipped ${o.displayName ?? o.orgId}: no write access to its config\n`);
    return {
      parent: f.orgGroup,
      orgs: ready.map((o) => ({ orgId: o.orgId, name: o.displayName ?? o.orgId })),
      refused: all.length - ready.length,
    };
  }
  const names = new Map<string, string>();
  try {
    for (const o of rowsOf(await call(groupApi(api), "GET", "orgs"))) {
      const id = String(o.id ?? "");
      const name = o.displayName ?? o.legalName;
      if (id && typeof name === "string") names.set(id, name);
    }
  } catch (e) {
    // names only help the `orgs:` block; an org given by id still runs without them
    if (!(e instanceof ApiError)) throw e;
  }
  return {
    parent: undefined,
    orgs: f.orgs.map((orgId) => ({ orgId, name: names.get(orgId) ?? orgId })),
    refused: 0,
  };
}

type RunOne = (cmd: string, argv: string[], org: GroupOrg) => Promise<number>;

/**
 * Runs `run` for each org in turn and reports one line per org at the end. A failing org does not
 * stop the others: the exit code is the first non-zero one. After a real apply the outcomes are
 * recorded on the parent (`POST /config/apply` with `results`, audit `config.group_apply`).
 */
export async function runGroup(
  cmd: string,
  argv: string[],
  f: GroupFlags,
  deps: {
    api: Api;
    out(s: string): void;
    err(s: string): void;
    run: RunOne;
  },
): Promise<number> {
  if (argv.includes("--resume"))
    throw new Error("--resume belongs to one org's apply: run it with --org <id>");
  const saved = argv.indexOf("--plan");
  if (saved >= 0 && !planOnly(argv))
    throw new Error("--plan <file>: a saved plan belongs to one org; run it with --org <id>");
  const { parent, orgs, refused } = await groupOrgs(deps.api, f, deps.err);
  if (!orgs.length) {
    deps.err("no org to run for\n");
    return refused ? EXIT.ERROR : EXIT.OK;
  }
  const results: { orgId: string; ok: boolean; error?: string }[] = [];
  let code: number = EXIT.OK;
  for (const org of orgs) {
    deps.out(`\n== ${org.name} (${org.orgId}) ==\n`);
    let c: number;
    let error: string | undefined;
    try {
      c = await deps.run(cmd, argvForOrg(cmd, argv, org.orgId), org);
    } catch (e) {
      c = EXIT.ERROR;
      error = (e as Error).message;
      deps.err(`${org.name}: ${error}\n`);
    }
    // 2 from `plan --detailed-exitcode` is "changes", not a failure of the org's run
    const ok = c === EXIT.OK || (cmd === "plan" && c === EXIT.USAGE);
    results.push({ orgId: org.orgId, ok, ...(error ? { error: error.slice(0, 500) } : {}) });
    // the first failure sets the exit code; "changes" only while nothing failed
    if (c !== EXIT.OK && (code === EXIT.OK || (!ok && code === EXIT.USAGE))) code = c;
  }
  if (refused && code === EXIT.OK) code = EXIT.ERROR;
  const failed = results.filter((r) => !r.ok).length;
  deps.out(
    `\n${results.length} org(s): ${results.length - failed} ok${failed ? `, ${failed} failed` : ""}\n`,
  );
  const wrote = cmd === "apply" && !argv.includes("--dry-run") && !planOnly(argv);
  if (wrote && parent !== undefined)
    await call(groupApi(deps.api), "POST", `config/apply?orgGroup=${encodeURIComponent(parent)}`, {
      results,
    });
  return code;
}
