import { readFileSync } from "node:fs";
import { type Args, CliError, EXIT, has, str } from "./args.ts";
import { type ConfigFile, DEFAULT_API } from "./ctx.ts";
import type { Fetch } from "./http.ts";

/**
 * Tokenless sign-in for CI (workload identity federation): the job's own OpenID identity token is
 * exchanged at POST /api/v1/oauth/token for a short-lived access token of a service account the
 * organization has chosen to trust that identity (`bivrotha service-accounts federations`).
 * Which CI system issues the identity token is known only here: its environment variables are read
 * in `identityToken`; everything else works with any OpenID issuer.
 */

export const GRANT_TOKEN_EXCHANGE = "urn:ietf:params:oauth:grant-type:token-exchange";
export const TOKEN_TYPE_JWT = "urn:ietf:params:oauth:token-type:jwt";
export const DEFAULT_AUDIENCE = "bivrotha";

export const oidcOn = (env: Record<string, string | undefined>) =>
  env.BIVROTHA_OIDC === "1" || env.BIVROTHA_OIDC?.toLowerCase() === "true";

/**
 * The job's identity token for `audience`. Order: a token file (`--id-token-file`), the
 * BIVROTHA_OIDC_TOKEN variable, then the runner's token endpoint when the job may request one
 * (the workflow needs `permissions: id-token: write`).
 */
export async function identityToken(
  env: Record<string, string | undefined>,
  f: Fetch,
  o: { audience: string; file?: string | undefined },
): Promise<string> {
  if (o.file) {
    const t = readFileSync(o.file, "utf8").trim();
    if (!t) throw new CliError(`${o.file} is empty`, EXIT.USAGE);
    return t;
  }
  if (env.BIVROTHA_OIDC_TOKEN?.trim()) return env.BIVROTHA_OIDC_TOKEN.trim();
  const url = env.ACTIONS_ID_TOKEN_REQUEST_URL;
  const bearer = env.ACTIONS_ID_TOKEN_REQUEST_TOKEN;
  if (!url || !bearer)
    throw new CliError(
      "no identity token: give --id-token-file, set BIVROTHA_OIDC_TOKEN, or run in a job that may " +
        "request one (in GitHub Actions: permissions: id-token: write)",
      EXIT.AUTH,
    );
  const u = new URL(url);
  u.searchParams.set("audience", o.audience);
  const r = await f(u.toString(), {
    headers: { authorization: `Bearer ${bearer}`, accept: "application/json" },
  }).catch((e: unknown) => {
    const why = e instanceof Error ? e.message : String(e);
    throw new CliError(`identity token request failed: ${why}`, EXIT.UNAVAILABLE);
  });
  const j = (await r.json().catch(() => ({}))) as { value?: unknown };
  if (!r.ok || typeof j.value !== "string" || !j.value)
    throw new CliError(`the runner gave no identity token (HTTP ${r.status})`, EXIT.AUTH);
  return j.value;
}

/** The answer of the exchange: a bearer token and how long it lives. */
export interface Exchanged {
  token: string;
  expiresIn: number;
}

/** Swaps an identity token for an access token of the service account the org trusts it as. */
export async function exchangeIdentityToken(
  f: Fetch,
  apiUrl: string,
  orgId: string,
  idToken: string,
): Promise<Exchanged> {
  const r = await f(`${apiUrl.replace(/\/+$/, "")}/api/v1/oauth/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": "bivrotha-cli" },
    body: new URLSearchParams({
      grant_type: GRANT_TOKEN_EXCHANGE,
      subject_token: idToken,
      subject_token_type: TOKEN_TYPE_JWT,
      org_id: orgId,
    }).toString(),
  }).catch((e: unknown) => {
    const why = e instanceof Error ? e.message : String(e);
    throw new CliError(`token exchange failed: ${why}`, EXIT.UNAVAILABLE);
  });
  const j = (await r.json().catch(() => ({}))) as {
    access_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!r.ok || !j.access_token) {
    const why = [j.error ?? "no token", j.error_description].filter(Boolean).join(": ");
    throw new CliError(
      `token exchange refused (HTTP ${r.status}): ${why}. Check the organization's federation ` +
        "for this issuer, audience and subject (bivrotha service-accounts federations list <id>)",
      r.status >= 500 ? EXIT.UNAVAILABLE : EXIT.AUTH,
    );
  }
  return { token: j.access_token, expiresIn: j.expires_in ?? 0 };
}

/** Where to sign in and as which org: flags, then BIVROTHA_* variables, then the profile. */
export function oidcTarget(
  a: Args,
  env: Record<string, string | undefined>,
  file: ConfigFile,
): { apiUrl: string; org: string; audience: string; profile: string } {
  const profile = str(a, "--profile") ?? env.BIVROTHA_PROFILE ?? file.current ?? "default";
  const p = file.profiles[profile] ?? {};
  const org = str(a, "--org") ?? env.BIVROTHA_ORG ?? p.org;
  if (!org)
    throw new CliError(
      "signing in with an identity token needs the org: pass --org <id> or set BIVROTHA_ORG",
      EXIT.USAGE,
    );
  const apiUrl = str(a, "--api") ?? env.BIVROTHA_API_URL ?? p.apiUrl ?? DEFAULT_API;
  return {
    apiUrl: apiUrl.replace(/\/+$/, ""),
    org,
    audience: str(a, "--audience") ?? env.BIVROTHA_OIDC_AUDIENCE ?? DEFAULT_AUDIENCE,
    profile,
  };
}

/** Commands that read or write files only: BIVROTHA_OIDC does not sign in for them. */
const OFFLINE = new Set([
  "login",
  "logout",
  "completion",
  "schema-of",
  "config",
  "schema",
  "help",
  "dev",
]);

/**
 * `BIVROTHA_OIDC=1`: any command that talks to the API signs in with the job's identity token, for
 * this process only (the token is put in the environment this run passes on, never written to
 * disk). An explicit token (--token, BIVROTHA_TOKEN) wins. Returns the environment to use.
 */
export async function withOidcToken(
  a: Args,
  env: Record<string, string | undefined>,
  file: () => ConfigFile,
  f: Fetch,
  io: { err(s: string): void },
): Promise<Record<string, string | undefined>> {
  const cmd = a.pos[0] ?? "";
  if (!oidcOn(env) || !cmd || OFFLINE.has(cmd) || has(a, "--token", "--help", "-h", "--version"))
    return env;
  if (cmd === "generate" && !has(a, "--live", "--registry")) return env;
  if (env.BIVROTHA_TOKEN) return env;
  const t = oidcTarget(a, env, file());
  const id = await identityToken(env, f, { audience: t.audience, file: str(a, "--id-token-file") });
  if (env.GITHUB_ACTIONS === "true") io.err(`::add-mask::${id}\n`);
  const x = await exchangeIdentityToken(f, t.apiUrl, t.org, id);
  if (env.GITHUB_ACTIONS === "true") io.err(`::add-mask::${x.token}\n`);
  return { ...env, BIVROTHA_TOKEN: x.token, BIVROTHA_ORG: env.BIVROTHA_ORG ?? t.org };
}
