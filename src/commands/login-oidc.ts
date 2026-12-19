import { type Args, CliError, EXIT, has, str } from "../args.ts";
import { readConfig, writeConfig } from "../ctx.ts";
import { exchangeIdentityToken, identityToken, oidcTarget } from "../oidc.ts";
import type { Env } from "./env.ts";

/**
 * `login --oidc --org <id> [--audience a] [--id-token-file f] [--print-token]`: tokenless sign-in
 * for CI. The token that comes back is kept like a login (it lives at most an hour) so the next
 * command of the job uses it; `--print-token` prints it and keeps nothing.
 */
export async function loginOidc(e: Env, a: Args): Promise<number> {
  const cfg = readConfig(e.dir);
  const t = oidcTarget(a, e.env, cfg);
  const mask = (s: string) => {
    if (e.env.GITHUB_ACTIONS === "true") e.io.err(`::add-mask::${s}\n`);
  };
  const id = await identityToken(e.env, e.fetch, {
    audience: t.audience,
    file: str(a, "--id-token-file"),
  });
  mask(id);
  const x = await exchangeIdentityToken(e.fetch, t.apiUrl, t.org, id);
  mask(x.token);
  if (has(a, "--print-token")) {
    e.io.out(`${x.token}\n`);
    return EXIT.OK;
  }
  const prev = cfg.profiles[t.profile] ?? {};
  try {
    e.secrets.set(`token:${t.profile}`, x.token);
  } catch (err) {
    throw new CliError(`could not keep the token: ${err instanceof Error ? err.message : err}`);
  }
  writeConfig(e.dir, {
    ...cfg,
    current: t.profile,
    profiles: { ...cfg.profiles, [t.profile]: { ...prev, apiUrl: t.apiUrl, org: t.org } },
  });
  e.io.err(
    `Signed in to ${t.apiUrl} as profile "${t.profile}" with an identity token ` +
      `(the token expires in ${x.expiresIn}s; it is kept in ${e.secrets.kind}).\n`,
  );
  return EXIT.OK;
}
