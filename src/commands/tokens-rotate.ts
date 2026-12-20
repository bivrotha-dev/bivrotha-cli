import { type Args, CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";
import { CREATE_AGENT_HELP } from "./tokens-create-agent.ts";

export const ROTATE_HELP = `bivrotha tokens rotate [<id>] [--overlap-hours 0..168] [--write-env]
  Replaces a token with a new one of the same name, scopes, read-only mark and allowed IPs, and prints
  the new token once. The old one keeps working for --overlap-hours (default 24; 0 ends it now), so
  a job can switch over without a gap. With no <id> it rotates the token in use, which a job may do
  on itself. --write-env replaces the token stored by \`bivrotha login\` with the new one (only for
  the token in use, and only when it comes from the store, not from BIVROTHA_TOKEN or --token).`;

export const ROTATE_SA_HELP = `bivrotha service-accounts rotate-token <id> <tokenId> [--overlap-hours 0..168]
  Replaces a token of a service account with a new one of the same scopes, printed once; the old one
  works for --overlap-hours (default 24; 0 revokes it now). Needs members.manage.`;

/** The `overlapHours` query value of --overlap-hours: 0 to 168, whole or fractional. */
export function overlapFlag(a: Args, help: string): string | undefined {
  const v = str(a, "--overlap-hours");
  if (v === undefined) return undefined;
  const n = Number(v);
  if (v === "" || !Number.isFinite(n) || n < 0 || n > 168)
    throw new CliError(`--overlap-hours must be 0 to 168\nusage: ${help}`, EXIT.USAGE);
  return String(n);
}

interface Me {
  tokenId?: string | null;
}
interface Rotated {
  token: string;
  previous?: { id: string; expiresAt: string };
}

/** `tokens rotate`: POST /tokens/{id}/rotate, and with --write-env the stored login becomes the new token. */
export async function rotateToken(e: Env): Promise<unknown> {
  const a = e.args;
  const ctx = e.ctx();
  const c = client(ctx, e.fetch);
  const overlap = overlapFlag(a, ROTATE_HELP);
  const write = has(a, "--write-env");
  if (write && ctx.tokenSource !== "store")
    throw new CliError(
      `--write-env replaces the token stored by \`bivrotha login\`; this one comes from ${ctx.tokenSource ?? "nowhere"}. Set BIVROTHA_TOKEN to the new token instead.`,
      EXIT.USAGE,
    );
  let id = a.pos[2];
  if (!id || write) {
    const me = (await c.mgmt("GET", "agents/me")) as Me;
    if (id && me.tokenId && id !== me.tokenId)
      throw usage(`--write-env applies to the token in use only\n${ROTATE_HELP}`);
    id ??= me.tokenId ?? undefined;
  }
  if (!id) throw usage(ROTATE_HELP);
  const r = (await c.mgmt("POST", `tokens/${encodeURIComponent(id)}/rotate`, {
    ...(overlap === undefined ? {} : { query: { overlapHours: overlap } }),
  })) as Rotated;
  if (write) {
    e.secrets.set(`token:${ctx.profileName}`, r.token);
    e.io.err(`Stored login "${ctx.profileName}" now holds the new token.\n`);
  }
  if (r.previous) e.io.err(`The old token works until ${r.previous.expiresAt}.\n`);
  return r;
}

/** `service-accounts rotate-token <id> <tokenId>`: POST .../tokens/{tokenId}/rotate. */
export async function rotateServiceToken(e: Env): Promise<unknown> {
  const a = e.args;
  const id = a.pos[2];
  const tokenId = a.pos[3];
  if (!id || !tokenId) throw usage(ROTATE_SA_HELP);
  const overlap = overlapFlag(a, ROTATE_SA_HELP);
  const r = (await client(e.ctx(), e.fetch).mgmt(
    "POST",
    `service-accounts/${encodeURIComponent(id)}/tokens/${encodeURIComponent(tokenId)}/rotate`,
    { ...(overlap === undefined ? {} : { query: { overlapHours: overlap } }) },
  )) as Rotated;
  if (r.previous) e.io.err(`The old token works until ${r.previous.expiresAt}.\n`);
  return r;
}

export const command: Command[] = [
  {
    names: ["tokens", "token"],
    when: (a) => a.pos[1] === "rotate",
    run: (e) => rotateToken(e),
    // one topic, one text: this file sorts after tokens-create-agent.ts and would replace its help
    help: { tokens: `${CREATE_AGENT_HELP}\n\n${ROTATE_HELP}` },
  },
  {
    names: ["service-accounts", "service-account", "sa"],
    when: (a) => a.pos[1] === "rotate-token",
    run: (e) => rotateServiceToken(e),
    help: { "service-accounts": ROTATE_SA_HELP },
  },
];
