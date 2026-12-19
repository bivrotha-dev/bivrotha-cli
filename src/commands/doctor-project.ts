import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { type Api, fetchState, planAgainstLive } from "../apply/client.ts";
import { loadConfig } from "../apply/load.ts";
import type { Ctx } from "../ctx.ts";
import type { Fetch } from "../http.ts";
import type { Check, Status } from "./doctor.ts";
import { detect, envVars } from "./init.ts";

// `bivrotha doctor --project <dir>` (DX-58): what goes wrong in a repository. Workspaces that
// declare different SDK versions, two installed copies of one SDK package, variables the framework
// reads that are not set, and a config file that no longer matches the live workspace.

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));
const SKIP_DIR = new Set([".git", "dist", "build", ".next", "vendor", "Pods", ".turbo", ".cache"]);
const SCOPE = "@bivrotha";
const MAX_DEPTH = 8;

const isDir = (p: string): boolean => {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};
const list = (p: string): string[] => {
  try {
    return readdirSync(p);
  } catch {
    return [];
  }
};
const readJson = (p: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(readFileSync(p, "utf8")) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

export interface Scan {
  /** package.json files of the project's own packages (none inside node_modules). */
  manifests: string[];
  /** Real paths of the installed @bivrotha/* packages, one per copy on disk. */
  installed: string[];
}

/** Walk the project: its package.json files, and every installed copy of an @bivrotha/* package. */
export function scanProject(root: string): Scan {
  const manifests: string[] = [];
  const installed = new Set<string>();
  const seen = new Set<string>();

  // node_modules: the scope folder, then the node_modules of every package (nested installs)
  const modules = (nm: string) => {
    let real: string;
    try {
      real = realpathSync(nm);
    } catch {
      return;
    }
    if (seen.has(real)) return;
    seen.add(real);
    const nested = (pkg: string) => {
      if (existsSync(join(pkg, "node_modules"))) modules(join(pkg, "node_modules"));
    };
    for (const e of list(nm)) {
      const p = join(nm, e);
      if (e === ".pnpm") {
        // the pnpm store: one folder per package version, each with its own node_modules
        for (const x of list(p)) nested(join(p, x));
      } else if (e.startsWith("@")) {
        for (const x of list(p)) {
          const pkg = join(p, x);
          if (e === SCOPE && existsSync(join(pkg, "package.json")))
            try {
              installed.add(realpathSync(pkg));
            } catch {
              // a dangling link is not an installed copy
            }
          nested(pkg);
        }
      } else if (!e.startsWith(".")) nested(p);
    }
  };

  const walk = (dir: string, depth: number) => {
    for (const f of list(dir)) {
      const p = join(dir, f);
      if (f === "node_modules") modules(p);
      else if (f === "package.json") manifests.push(p);
      else if (!SKIP_DIR.has(f) && depth < MAX_DEPTH && isDir(p)) walk(p, depth + 1);
    }
  };
  walk(root, 0);
  return { manifests: manifests.sort(), installed: [...installed].sort() };
}

const DEP_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
/** Ranges that name a local package, not a published version. */
const LOCAL = /^(workspace:|link:|file:|portal:)/;

/** Variable names set (non-empty) in the .env* files of a folder; example files do not count. */
export function envFileVars(dir: string): Set<string> {
  const out = new Set<string>();
  for (const f of list(dir)) {
    if (!/^\.env(\..+)?$/.test(f) || /\.(example|sample|template|dist)$/.test(f)) continue;
    let text: string;
    try {
      text = readFileSync(join(dir, f), "utf8");
    } catch {
      continue;
    }
    for (const line of text.split("\n")) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
      if (m?.[1] && (m[2] ?? "").trim().replace(/^["']|["']$/g, "")) out.add(m[1]);
    }
  }
  return out;
}

const CONFIG_FILES = ["bivrotha.yaml", "bivrotha.yml", "bivrotha.json"];

/**
 * The project checks. `env` is the process environment; `configEnv` the config environment
 * overlay to plan (`--env`). The drift check calls the API and is skipped without a token.
 */
export async function projectChecks(
  root: string,
  ctx: Ctx,
  f: Fetch,
  env: Record<string, string | undefined>,
  configEnv?: string,
): Promise<Check[]> {
  const out: Check[] = [];
  const add = (check: string, status: Status, detail: string) =>
    out.push({ check, status, detail });
  if (!isDir(root)) {
    add("project", "fail", `${root} is not a directory`);
    return out;
  }
  const rel = (p: string) => relative(root, p) || ".";
  const scan = scanProject(root);
  // installed copies are real paths: name them from the project's real path
  let realRoot = root;
  try {
    realRoot = realpathSync(root);
  } catch {
    // keep the path as given
  }

  // sdk versions: every workspace declares the same range of each @bivrotha/* package
  const declared = new Map<string, Map<string, string[]>>();
  const users = new Set<string>();
  for (const file of scan.manifests) {
    const pkg = readJson(file);
    for (const field of DEP_FIELDS)
      for (const [name, range] of Object.entries((pkg[field] ?? {}) as Record<string, unknown>)) {
        if (!name.startsWith(`${SCOPE}/`) || typeof range !== "string") continue;
        users.add(dirname(file));
        if (LOCAL.test(range)) continue;
        const ranges = declared.get(name) ?? new Map<string, string[]>();
        const where = ranges.get(range) ?? [];
        if (!where.includes(rel(dirname(file)))) where.push(rel(dirname(file)));
        ranges.set(range, where);
        declared.set(name, ranges);
      }
  }
  const names = [...declared].sort(([a], [b]) => (a < b ? -1 : 1));
  const split = names.filter(([, ranges]) => ranges.size > 1);
  if (!declared.size)
    add(
      "sdk versions",
      "skip",
      `no ${SCOPE}/* dependency declared in ${scan.manifests.length} package.json file(s)`,
    );
  else if (split.length)
    add(
      "sdk versions",
      "fail",
      `${split
        .map(
          ([name, ranges]) =>
            `${name}: ${[...ranges].map(([r, where]) => `${r} (${where.join(", ")})`).join(", ")}`,
        )
        .join("; ")}: use one version in every workspace`,
    );
  else
    add(
      "sdk versions",
      "pass",
      names.map(([name, ranges]) => `${name} ${[...ranges.keys()][0]}`).join(", "),
    );

  // duplicate sdk: one copy on disk per package (links to the same folder are one copy)
  const copies = new Map<string, string[]>();
  for (const dir of scan.installed) {
    const pkg = readJson(join(dir, "package.json"));
    const name = typeof pkg.name === "string" ? pkg.name : dir;
    copies.set(name, [
      ...(copies.get(name) ?? []),
      `${String(pkg.version ?? "?")} at ${relative(realRoot, dir)}`,
    ]);
  }
  const dup = [...copies].filter(([, at]) => at.length > 1);
  if (!copies.size)
    add("duplicate sdk", "skip", `no ${SCOPE}/* package installed under node_modules`);
  else if (dup.length)
    add(
      "duplicate sdk",
      "fail",
      `${dup.map(([name, at]) => `${name}: ${at.join(", ")}`).join("; ")}: two copies keep separate queues and consent state; dedupe the install`,
    );
  else add("duplicate sdk", "pass", `one copy each of ${[...copies.keys()].join(", ")}`);

  // env: per workspace that uses the SDK (the root when none declares it)
  const rootVars = envFileVars(root);
  const missing: string[] = [];
  const found: string[] = [];
  for (const dir of users.size ? [...users].sort() : [root]) {
    let d: ReturnType<typeof detect>;
    try {
      d = detect(dir);
    } catch {
      continue; // an unreadable package.json: nothing to say about its variables
    }
    const need = envVars(d).required;
    if (!need.length) continue;
    const here = envFileVars(dir);
    const lack = need.filter((v) => !here.has(v) && !rootVars.has(v) && !env[v]);
    if (lack.length) missing.push(`${rel(dir)} (${d.framework}): ${lack.join(", ")}`);
    else found.push(`${rel(dir)} (${d.framework}): ${need.join(", ")}`);
  }
  if (missing.length)
    add(
      "env",
      "fail",
      `not set in a .env file or the environment: ${missing.join("; ")} (\`bivrotha init\` writes them)`,
    );
  else if (found.length) add("env", "pass", found.join("; "));
  else add("env", "skip", "this kind of project takes its key in code, not from the environment");

  // config drift: the same plan `bivrotha plan` computes, counted
  const file = CONFIG_FILES.map((n) => join(root, n)).find(existsSync);
  if (!file) add("config drift", "skip", "no bivrotha.yaml in the project");
  else if (!ctx.token) add("config drift", "skip", "needs a token: run `bivrotha login`");
  else
    try {
      const api: Api = { base: ctx.apiUrl, token: ctx.token, org: ctx.org, http: f };
      const desired = await loadConfig(file, { env: configEnv, environ: env });
      const changes = await planAgainstLive(api, desired, false, await fetchState(api));
      const n = (op: string) => changes.filter((c) => c.op === op).length;
      if (!changes.length) add("config drift", "pass", `${rel(file)} matches the live workspace`);
      else
        add(
          "config drift",
          "warn",
          `${changes.length} change(s) between ${rel(file)} and the live workspace (${n("create")} to create, ${n("update")} to update): run \`bivrotha plan ${rel(file)}\``,
        );
    } catch (e) {
      add("config drift", "warn", `could not plan ${rel(file)}: ${msg(e)}`);
    }
  return out;
}
