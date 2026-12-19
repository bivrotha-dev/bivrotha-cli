import { spawnSync } from "node:child_process";
import { platform } from "node:os";
import { type Args, CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { type ConfigFile, DEFAULT_API, type Profile, readConfig, writeConfig } from "../ctx.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";
import { loginOidc } from "./login-oidc.ts";

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function openBrowser(url: string): boolean {
  const cmd = platform() === "darwin" ? "open" : platform() === "win32" ? "cmd" : "xdg-open";
  const args = platform() === "win32" ? ["/c", "start", "", url] : [url];
  return spawnSync(cmd, args, { stdio: "ignore" }).status === 0;
}

/**
 * RFC 8628 device authorization against the management API (`/api/v1/auth/device`).
 * Returns undefined when the server does not offer it, so login falls back to pasting a token.
 */
export async function deviceLogin(e: Env, apiUrl: string): Promise<string | undefined> {
  const f = e.fetch;
  const start = await f(`${apiUrl}/api/v1/auth/device`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ client_id: "bivrotha-cli", scope: "mgmt" }),
  }).catch(() => undefined);
  if (!start || start.status === 404 || start.status === 405) return undefined;
  if (!start.ok) throw new CliError(`device login: HTTP ${start.status}`, EXIT.AUTH);
  const d = (await start.json()) as {
    device_code: string;
    user_code: string;
    verification_uri: string;
    verification_uri_complete?: string;
    interval?: number;
    expires_in?: number;
  };
  const url = d.verification_uri_complete ?? d.verification_uri;
  e.io.err(`Open ${url} and confirm the code ${d.user_code}\n`);
  if (e.tty) openBrowser(url);
  let interval = (d.interval ?? 5) * 1000;
  const deadline = Date.now() + (d.expires_in ?? 900) * 1000;
  while (Date.now() < deadline) {
    await sleep(interval);
    const r = await f(`${apiUrl}/api/v1/auth/device/token`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: d.device_code,
        client_id: "bivrotha-cli",
      }),
    });
    const j = (await r.json().catch(() => ({}))) as { access_token?: string; error?: string };
    if (j.access_token) return j.access_token;
    if (j.error === "slow_down") interval += 5000;
    else if (j.error && j.error !== "authorization_pending")
      throw new CliError(`device login: ${j.error}`, EXIT.AUTH);
  }
  throw new CliError("device login timed out", EXIT.AUTH);
}

/** `login [--token t] [--device] [--oidc] [--profile p] [--api url] [--org id]` */
export async function login(e: Env, a: Args): Promise<number> {
  if (has(a, "--oidc")) return loginOidc(e, a);
  const cfg = readConfig(e.dir);
  const name = str(a, "--profile") ?? cfg.current ?? "default";
  const prev = cfg.profiles[name] ?? {};
  const apiUrl = (str(a, "--api") ?? prev.apiUrl ?? DEFAULT_API).replace(/\/+$/, "");
  let token = str(a, "--token") ?? (has(a, "--with-token") ? undefined : e.env.BIVROTHA_TOKEN);
  if (has(a, "--with-token")) token = e.stdin?.trim();
  if (!token && !has(a, "--no-device")) token = await deviceLogin(e, apiUrl);
  if (!token) {
    if (!e.io.prompt)
      throw new CliError(
        "not a terminal: pass --token, pipe one with --with-token, or set BIVROTHA_TOKEN",
        EXIT.USAGE,
      );
    const page = `${apiUrl}/settings/tokens?new=cli`;
    e.io.err(`Create a personal access token at ${page}\n`);
    if (e.tty) openBrowser(page);
    token = (await e.io.prompt("Paste the token: ", true)).trim();
  }
  if (!token) throw new CliError("no token", EXIT.AUTH);
  // Validate before saving anything.
  const ctx = { ...e.baseCtx, apiUrl, token, org: undefined, profileName: name, profile: prev };
  const orgs = (await client(ctx, e.fetch).mgmt("GET", "orgs")) as { id: string; name?: string }[];
  const list = Array.isArray(orgs) ? orgs : [];
  const org = str(a, "--org") ?? prev.org ?? (list.length === 1 ? list[0]?.id : undefined);
  const profile: Profile = { ...prev, apiUrl, ...(org ? { org } : {}) };
  const edge = str(a, "--edge");
  if (edge) profile.edgeUrl = edge;
  const next: ConfigFile = {
    ...cfg,
    current: name,
    profiles: { ...cfg.profiles, [name]: profile },
  };
  e.secrets.set(`token:${name}`, token);
  writeConfig(e.dir, next);
  e.io.err(`Logged in to ${apiUrl} as profile "${name}" (token in ${e.secrets.kind}).\n`);
  if (!org && list.length > 1)
    e.io.err(`You belong to ${list.length} orgs; pick one: bivrotha use org <id>\n`);
  return EXIT.OK;
}

export function logout(e: Env, a: Args): number {
  const cfg = readConfig(e.dir);
  const name = str(a, "--profile") ?? cfg.current ?? "default";
  e.secrets.delete(`token:${name}`);
  if (has(a, "--forget")) {
    delete cfg.profiles[name];
    if (cfg.current === name) delete cfg.current;
  }
  writeConfig(e.dir, cfg);
  e.io.err(`Logged out of profile "${name}".\n`);
  return EXIT.OK;
}

/** `use org|property|profile|key <value>`: update the current profile (CLI-2 contexts). */
export function use(e: Env, a: Args): number {
  const what = need(a, 1, "bivrotha use org|property|profile|key <value>");
  const val = need(a, 2, `bivrotha use ${what} <value>`);
  const cfg = readConfig(e.dir);
  const name = str(a, "--profile") ?? cfg.current ?? "default";
  const p: Profile = { ...(cfg.profiles[name] ?? {}) };
  if (what === "profile") {
    if (!cfg.profiles[val]) throw new CliError(`no profile "${val}"`, EXIT.NOT_FOUND);
    cfg.current = val;
  } else if (what === "org") p.org = val;
  else if (what === "property") p.property = val;
  else if (what === "key") {
    // Edge secret for the current property, kept in the keychain, never in config.json.
    const prop = str(a, "--property") ?? p.property;
    if (!prop) throw usage("bivrotha use property <id> first, or pass --property");
    e.secrets.set(`key:${prop}`, val);
  } else throw usage("bivrotha use org|property|profile|key <value>");
  if (what !== "profile") cfg.profiles[name] = p;
  writeConfig(e.dir, cfg);
  e.io.err(`${what} set${what === "key" ? "" : ` to ${val}`} (profile "${cfg.current ?? name}")\n`);
  return EXIT.OK;
}

/** `env set <name> <propertyId>` / `env list` (CLI-17). */
export function envCmd(e: Env, a: Args): number | unknown {
  const sub = a.pos[1] ?? "list";
  const cfg = readConfig(e.dir);
  const name = str(a, "--profile") ?? cfg.current ?? "default";
  const p: Profile = { ...(cfg.profiles[name] ?? {}) };
  if (sub === "list")
    return Object.entries(p.environments ?? {}).map(([env, v]) => ({ env, property: v.property }));
  if (sub === "set") {
    const env = need(a, 2, "bivrotha env set <name> <propertyId>");
    const property = need(a, 3, "bivrotha env set <name> <propertyId>");
    p.environments = { ...p.environments, [env]: { property } };
  } else if (sub === "rm") {
    const env = need(a, 2, "bivrotha env rm <name>");
    const { [env]: _, ...rest } = p.environments ?? {};
    p.environments = rest;
  } else throw usage("bivrotha env list|set|rm");
  cfg.profiles[name] = p;
  writeConfig(e.dir, cfg);
  return EXIT.OK;
}

export async function whoami(e: Env): Promise<unknown> {
  const c = client(e.ctx(), e.fetch);
  const orgs = await c.mgmt("GET", "orgs");
  return {
    profile: c.ctx.profileName,
    api: c.ctx.apiUrl,
    edge: c.ctx.edgeUrl,
    org: c.ctx.org ?? null,
    property: c.ctx.property ?? null,
    environment: c.ctx.envName ?? null,
    edgeKey: c.ctx.apiKey ? "set" : "missing",
    // the store is only asked for its kind when the token came from it: CI never spawns keychain tools
    tokenStore: c.ctx.tokenSource === "store" ? e.secrets.kind : c.ctx.tokenSource,
    configDir: e.dir,
    orgs,
  };
}

/**
 * `auth token [--json]`: the token this invocation resolves (flags, BIVROTHA_TOKEN, then the
 * profile's keychain entry), on stdout, so other tools reuse the login without their own store.
 */
export function authToken(e: Env, a: Args): number {
  if (a.pos[1] !== "token") throw usage("bivrotha auth token [--profile p] [--json]");
  const c = e.ctx();
  if (!c.token)
    throw new CliError(
      "not logged in: run `bivrotha login`, pass --token, or set BIVROTHA_TOKEN",
      EXIT.AUTH,
    );
  e.io.out(
    has(a, "--json")
      ? `${JSON.stringify({ apiUrl: c.apiUrl, org: c.org ?? null, token: c.token })}\n`
      : `${c.token}\n`,
  );
  return EXIT.OK;
}

export const command: Command[] = [
  { names: ["login"], run: (e) => login(e, e.args) },
  { names: ["logout"], run: (e) => logout(e, e.args) },
  { names: ["whoami"], run: whoami },
  { names: ["use"], run: (e) => use(e, e.args) },
  { names: ["env"], run: (e) => envCmd(e, e.args) },
  {
    names: ["auth"],
    run: (e) => authToken(e, e.args),
    help: {
      auth: "bivrotha auth token [--profile p] [--json]   print the stored token (--json: apiUrl, org, token), for scripts and other tools",
    },
    complete: { auth: ["token"] },
  },
];
