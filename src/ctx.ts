import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { type Args, CliError, EXIT, has, str } from "./args.ts";

export const DEFAULT_API = "https://app.bivrotha.com";
export const DEFAULT_EDGE = "https://edge.bivrotha.com";

/** One named profile (CLI-2). Tokens are never stored here: see Secrets. */
export interface Profile {
  apiUrl?: string;
  edgeUrl?: string;
  org?: string;
  property?: string;
  /** CLI-17: --env name -> property id (and optional edge key reference). */
  environments?: Record<string, { property: string }>;
}
export interface ConfigFile {
  current?: string;
  profiles: Record<string, Profile>;
}

/** Where secrets live. The OS keychain when there is one, else a 0600 file. Injectable for tests. */
export interface Secrets {
  get(account: string): string | undefined;
  set(account: string, value: string): void;
  delete(account: string): void;
  readonly kind: string;
}

const SERVICE = "bivrotha-cli";

export function configDir(env: Record<string, string | undefined>): string {
  if (env.BIVROTHA_CONFIG_DIR) return env.BIVROTHA_CONFIG_DIR;
  const base = env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config");
  return join(base, "bivrotha");
}

export function readConfig(dir: string): ConfigFile {
  const f = join(dir, "config.json");
  if (!existsSync(f)) return { profiles: {} };
  const c = JSON.parse(readFileSync(f, "utf8")) as ConfigFile;
  return { ...c, profiles: c.profiles ?? {} };
}
export function writeConfig(dir: string, c: ConfigFile): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  writeFileSync(join(dir, "config.json"), `${JSON.stringify(c, null, 2)}\n`);
}

/** File fallback: one JSON map, mode 0600. Used when no keychain tool is on PATH (CI, containers). */
export function fileSecrets(dir: string): Secrets {
  const f = join(dir, "credentials.json");
  const load = (): Record<string, string> =>
    existsSync(f) ? (JSON.parse(readFileSync(f, "utf8")) as Record<string, string>) : {};
  const save = (m: Record<string, string>) => {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(f, `${JSON.stringify(m, null, 2)}\n`, { mode: 0o600 });
    chmodSync(f, 0o600);
  };
  return {
    kind: `file ${f}`,
    get: (a) => load()[a],
    set: (a, v) => save({ ...load(), [a]: v }),
    delete: (a) => {
      const m = load();
      delete m[a];
      if (Object.keys(m).length) save(m);
      else rmSync(f, { force: true });
    },
  };
}

const ok = (cmd: string, args: string[], input?: string) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", ...(input === undefined ? {} : { input }) });
  return r.error || r.status !== 0 ? undefined : r.stdout;
};

/** macOS `security` or libsecret `secret-tool`; falls back to the file store. */
export function osSecrets(dir: string): Secrets {
  const fallback = fileSecrets(dir);
  if (platform() === "darwin" && ok("security", ["help"]) !== undefined)
    return {
      kind: "macOS keychain",
      get: (a) => ok("security", ["find-generic-password", "-s", SERVICE, "-a", a, "-w"])?.trim(),
      // -w as the last argument makes `security` prompt; the value is passed as an argument instead.
      // shortcut: the token is briefly visible in the process list to the same user, upgrade to a keychain binding if that matters.
      set: (a, v) => {
        if (
          ok("security", ["add-generic-password", "-U", "-s", SERVICE, "-a", a, "-w", v]) ===
          undefined
        )
          throw new CliError("could not write to the macOS keychain");
      },
      delete: (a) => void ok("security", ["delete-generic-password", "-s", SERVICE, "-a", a]),
    };
  if (platform() === "linux" && ok("secret-tool", ["--version"]) !== undefined)
    return {
      kind: "libsecret",
      get: (a) =>
        ok("secret-tool", ["lookup", "service", SERVICE, "account", a])?.trim() || undefined,
      set: (a, v) => {
        if (
          ok(
            "secret-tool",
            ["store", "--label", "Bivrotha CLI", "service", SERVICE, "account", a],
            v,
          ) === undefined
        )
          throw new CliError("could not write to the secret service");
      },
      delete: (a) => void ok("secret-tool", ["clear", "service", SERVICE, "account", a]),
    };
  return fallback;
}

export interface Ctx {
  profileName: string;
  profile: Profile;
  apiUrl: string;
  edgeUrl: string;
  token?: string | undefined;
  org?: string | undefined;
  property?: string | undefined;
  /** Edge property secret (bvk_...), for edge calls. */
  apiKey?: string | undefined;
  envName?: string | undefined;
  /** `--dry-run`: every management write runs rolled back and answers what it would do (DX-86). */
  dryRun?: boolean | undefined;
  /** Test mode (`--test` or BIVROTHA_TEST=1): every edge call carries `X-Bivrotha-Test: 1`. */
  test?: boolean | undefined;
  /** Notes for stderr, e.g. deprecated NET_* variables. */
  warnings: string[];
}

const on = (s: string | undefined) => s === "1" || s?.toLowerCase() === "true";

/** `--test` (or `--test=0` to switch it off) beats BIVROTHA_TEST. */
function testSwitch(a: Args, fromEnv: string | undefined): boolean {
  if (!has(a, "--test")) return on(fromEnv);
  const v = a.flags.get("--test");
  return v === true || on(v);
}

/**
 * Resolution order, highest first: flags, BIVROTHA_* variables, deprecated NET_* variables,
 * the selected profile, defaults. Shared variable names with the MCP server and SDKs (CLI-1, C9).
 */
export function resolveCtx(
  a: Args,
  env: Record<string, string | undefined>,
  file: ConfigFile,
  secrets?: Secrets,
): Ctx {
  const warnings: string[] = [];
  const v = (name: string): string | undefined => {
    const b = env[`BIVROTHA_${name}`];
    if (b) return b;
    const legacy = name === "TOKEN" ? "NET_API_TOKEN" : `NET_${name}`;
    const n = env[legacy];
    if (n) warnings.push(`${legacy} is deprecated; use BIVROTHA_${name}`);
    return n || undefined;
  };
  const profileName = str(a, "--profile") ?? v("PROFILE") ?? file.current ?? "default";
  const profile = file.profiles[profileName] ?? {};
  if (str(a, "--profile") && !file.profiles[profileName])
    throw new CliError(
      `no profile "${profileName}"; run: bivrotha login --profile ${profileName}`,
      EXIT.USAGE,
    );
  const envName = str(a, "--env") ?? v("ENV");
  let property = str(a, "--property") ?? v("PROPERTY_ID");
  if (envName) {
    const e = profile.environments?.[envName];
    if (!e)
      throw new CliError(
        `no environment "${envName}" in profile ${profileName}; run: bivrotha env set ${envName} <propertyId>`,
        EXIT.USAGE,
      );
    property = str(a, "--property") ?? e.property;
  }
  property ??= profile.property;
  // Only touch the keychain for a saved profile, so CI and tests never spawn keychain tools.
  const vault = file.profiles[profileName] ? secrets : undefined;
  const token = str(a, "--token") ?? v("TOKEN") ?? vault?.get(`token:${profileName}`);
  const apiKey = v("API_KEY") ?? (property ? vault?.get(`key:${property}`) : undefined);
  return {
    profileName,
    profile,
    apiUrl: (str(a, "--api") ?? v("API_URL") ?? profile.apiUrl ?? DEFAULT_API).replace(/\/+$/, ""),
    edgeUrl: (str(a, "--edge") ?? v("EDGE_URL") ?? profile.edgeUrl ?? DEFAULT_EDGE).replace(
      /\/+$/,
      "",
    ),
    token,
    org: str(a, "--org") ?? v("ORG") ?? profile.org,
    property,
    apiKey,
    envName,
    dryRun: has(a, "--dry-run"),
    test: testSwitch(a, env.BIVROTHA_TEST),
    warnings,
  };
}
