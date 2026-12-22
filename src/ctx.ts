import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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
  /** User command aliases (`bivrotha alias set`): first word -> the words it stands for. */
  aliases?: Record<string, string>;
}

/** Where secrets live. The OS keychain when there is one, else a 0600 file. Injectable for tests. */
export interface Secrets {
  get(account: string): string | undefined;
  set(account: string, value: string): void;
  delete(account: string): void;
  readonly kind: string;
}

const SERVICE = "bivrotha-cli";

/**
 * Windows keeps its config under %APPDATA%\\bivrotha; a profile saved by an older CLI in
 * ~/.config/bivrotha is moved there once, so existing logins survive.
 */
export function configDir(
  env: Record<string, string | undefined>,
  plat: string = platform(),
): string {
  if (env.BIVROTHA_CONFIG_DIR) return env.BIVROTHA_CONFIG_DIR;
  const legacy = join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), ".config"), "bivrotha");
  if (plat !== "win32" || env.XDG_CONFIG_HOME || !env.APPDATA) return legacy;
  const dir = join(env.APPDATA, "bivrotha");
  if (!existsSync(dir) && existsSync(legacy)) {
    mkdirSync(env.APPDATA, { recursive: true });
    try {
      renameSync(legacy, dir);
    } catch {
      return legacy; // locked or on another drive: keep using it, the next run tries again
    }
  }
  return dir;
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
export function fileSecrets(dir: string, name = "credentials.json"): Secrets {
  const f = join(dir, name);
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

/** Encrypts and decrypts one secret for the current user; undefined when it could not. */
export interface Dpapi {
  protect(secret: string): string | undefined;
  unprotect(blob: string): string | undefined;
}

// The secret arrives on stdin, so it never appears in the process list.
const PS = ["-NoProfile", "-NonInteractive", "-Command"];
const PS_PROTECT =
  "Add-Type -AssemblyName System.Security; $b=[Text.Encoding]::UTF8.GetBytes([Console]::In.ReadToEnd()); " +
  "[Console]::Out.Write([Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b,$null,'CurrentUser')))";
const PS_UNPROTECT =
  "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); " +
  "[Console]::Out.Write([Text.Encoding]::UTF8.GetString([Security.Cryptography.ProtectedData]::Unprotect($b,$null,'CurrentUser')))";

/** Windows DPAPI (CurrentUser scope) through powershell.exe; no npm dependency. */
export const powershellDpapi: Dpapi = {
  protect: (s) => ok("powershell.exe", [...PS, PS_PROTECT], s)?.trim() || undefined,
  unprotect: (b) => ok("powershell.exe", [...PS, PS_UNPROTECT], b),
};

/** The file store with every value encrypted: credentials.dpapi.json holds base64 DPAPI blobs. */
export function dpapiSecrets(dir: string, p: Dpapi): Secrets {
  const inner = fileSecrets(dir, "credentials.dpapi.json");
  const plain = join(dir, "credentials.json");
  // One-time migration: encrypt each entry of a plain credentials.json, then delete it.
  if (existsSync(plain)) {
    try {
      const old = JSON.parse(readFileSync(plain, "utf8")) as Record<string, string>;
      const blobs = Object.entries(old).map(([a, v]) => [a, p.protect(v)] as const);
      if (blobs.every(([, b]) => b !== undefined)) {
        for (const [a, b] of blobs) inner.set(a, b as string);
        rmSync(plain, { force: true });
      }
    } catch {
      // unreadable plain file: leave it, `bivrotha login` writes the encrypted store
    }
  }
  return {
    kind: `Windows DPAPI (${join(dir, "credentials.dpapi.json")})`,
    get: (a) => {
      const b = inner.get(a);
      return b === undefined ? undefined : p.unprotect(b);
    },
    set: (a, v) => {
      const b = p.protect(v);
      if (b === undefined) throw new CliError("could not encrypt the token with Windows DPAPI");
      inner.set(a, b);
    },
    delete: (a) => inner.delete(a),
  };
}

/** macOS `security`, libsecret `secret-tool` or Windows DPAPI; falls back to the file store. */
export function osSecrets(dir: string, plat: string = platform()): Secrets {
  const fallback = fileSecrets(dir);
  if (plat === "win32") {
    if (ok("powershell.exe", [...PS, "exit 0"]) !== undefined)
      return dpapiSecrets(dir, powershellDpapi);
    return { ...fallback, kind: `${fallback.kind} (not encrypted)` };
  }
  if (plat === "darwin" && ok("security", ["help"]) !== undefined)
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
  if (plat === "linux" && ok("secret-tool", ["--version"]) !== undefined)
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
  /** Where the token came from: "flag (--token)", "environment (NAME)" or "store" (keychain or file). */
  tokenSource?: string | undefined;
  org?: string | undefined;
  property?: string | undefined;
  /** Edge property secret (bvk_...), for edge calls. */
  apiKey?: string | undefined;
  envName?: string | undefined;
  /**
   * `--env-space prod|staging|dev` or BIVROTHA_ENV_SPACE (OP-12): the environment data space every
   * management call reads and writes, sent as `?environment=`. Absent: production. Not the same as
   * `--env`, which names a saved property.
   */
  envSpace?: EnvSpace | undefined;
  /** `--dry-run`: every management write runs rolled back and answers what it would do (DX-86). */
  dryRun?: boolean | undefined;
  /** Test mode (`--test` or BIVROTHA_TEST=1): every edge call carries `X-Bivrotha-Test: 1`. */
  test?: boolean | undefined;
  /**
   * `--api-version <date>` or BIVROTHA_API_VERSION: sent as the API-Version header on every call. It
   * asserts the contract the caller was built against and never selects behaviour (DX-85).
   */
  apiVersion?: string | undefined;
  /** Notes for stderr, e.g. deprecated NET_* variables. */
  warnings: string[];
}

export const ENV_SPACES = ["prod", "staging", "dev"] as const;
export type EnvSpace = (typeof ENV_SPACES)[number];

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
    // order for the token: BIVROTHA_TOKEN, BIVROTHA_API_TOKEN, NET_API_TOKEN
    const old = name === "TOKEN" ? ["BIVROTHA_API_TOKEN", "NET_API_TOKEN"] : [`NET_${name}`];
    for (const legacy of old) {
      const n = env[legacy];
      if (n) {
        warnings.push(`${legacy} is deprecated; use BIVROTHA_${name}`);
        return n;
      }
    }
    return undefined;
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
  const space = str(a, "--env-space") ?? v("ENV_SPACE");
  if (space !== undefined && !(ENV_SPACES as readonly string[]).includes(space))
    throw new CliError(`--env-space is prod, staging or dev, not "${space}"`, EXIT.USAGE);
  // Only touch the keychain for a saved profile, so CI and tests never spawn keychain tools.
  const vault = file.profiles[profileName] ? secrets : undefined;
  const given = str(a, "--token") ?? v("TOKEN");
  const token = given ?? vault?.get(`token:${profileName}`);
  const tokenName = ["BIVROTHA_TOKEN", "BIVROTHA_API_TOKEN", "NET_API_TOKEN"].find((n) => env[n]);
  const tokenSource = !token
    ? undefined
    : str(a, "--token")
      ? "flag (--token)"
      : given
        ? `environment (${tokenName})`
        : "store";
  // Credential kind by prefix (DX-11): a property key is not a management token. Never printed.
  if (token?.startsWith("bvk_") || token?.startsWith("bvp_"))
    throw new CliError(
      "not_a_management_token: the token is a property key (bvk_ or bvp_); use a bvpat_ management token: run bivrotha login or set BIVROTHA_TOKEN",
      EXIT.USAGE,
    );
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
    tokenSource,
    org: str(a, "--org") ?? v("ORG") ?? profile.org,
    property,
    apiKey,
    envName,
    envSpace: space as EnvSpace | undefined,
    dryRun: has(a, "--dry-run"),
    test: testSwitch(a, env.BIVROTHA_TEST),
    apiVersion: str(a, "--api-version") ?? env.BIVROTHA_API_VERSION,
    warnings,
  };
}
