import { CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const SANDBOX_HELP = `bivrotha sandbox create --seed commerce|saas [--name <label>] [--expires <days>] [--wait]
bivrotha sandbox status [--org <id>]
bivrotha sandbox reset [--seed commerce|saas] [--org <id>] [--wait]
  A sandbox with data in it: a throwaway org filled with 300 profiles, 2,000 events, a catalog,
  4 audiences and 3 flags, built through the real pipeline.
  create  makes the org, its key and a token bound to it (shown once) and starts the seed.
  status  shows the seed's status (running, ready, failed) and its counts.
  reset   removes the sandbox's data and seeds it again (--seed switches dataset).
  --wait  polls until the seed is ready (at most 300 s; exit 6 when it is still running).`;

const SEEDS = ["commerce", "saas"];
type Status = { status?: string; error?: string | null };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function seedOf(e: Env, required: boolean): string | undefined {
  const seed = str(e.args, "--seed");
  if (seed === undefined && required) throw usage(SANDBOX_HELP);
  if (seed !== undefined && !SEEDS.includes(seed))
    throw new CliError("--seed must be commerce or saas", EXIT.USAGE);
  return seed;
}

/** Polls GET /agents/sandbox until the seed has ended; the status document, or a CliError. */
async function waitReady(e: Env, token: string | undefined, orgId: string | undefined) {
  const c = client(e.ctx(), e.fetch);
  const until = Date.now() + 300_000;
  for (;;) {
    const s = (await c.mgmt("GET", "agents/sandbox", {
      query: orgId ? { orgId } : {},
      ...(token ? { headers: { authorization: `Bearer ${token}` } } : {}),
    })) as Status;
    if (s.status === "ready") return s;
    if (s.status === "failed" || s.status === "retired")
      throw new CliError(`sandbox seed ${s.status}${s.error ? `: ${s.error}` : ""}`);
    if (Date.now() >= until)
      throw new CliError(
        "the sandbox is still seeding after 300 s (it keeps running)",
        EXIT.UNAVAILABLE,
      );
    await sleep(3000);
  }
}

export async function sandbox(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const sub = a.pos[1] ?? "status";
  if (sub === "create") {
    const seed = seedOf(e, true);
    const days = str(a, "--expires");
    const made = (await c.mgmt("POST", "agents/tokens", {
      body: {
        name: str(a, "--name") ?? `sandbox-${seed}`,
        sandbox: { seed },
        ...(days ? { expiresInDays: Number(days) } : {}),
      },
    })) as { token?: string; sandboxOrgId?: string };
    if (!has(a, "--wait")) return made;
    // The new token is bound to the sandbox: it reads the sandbox's own status.
    return { ...made, seedStatus: await waitReady(e, made.token, made.sandboxOrgId) };
  }
  if (sub === "status" || sub === "show") return c.mgmt("GET", "agents/sandbox");
  if (sub === "reset") {
    const seed = seedOf(e, false);
    const out = await c.mgmt("POST", "agents/sandbox/reset", { body: seed ? { seed } : {} });
    if (!has(a, "--wait")) return out;
    return { ...(out as object), seedStatus: await waitReady(e, undefined, undefined) };
  }
  throw usage(SANDBOX_HELP);
}

export const command: Command = {
  names: ["sandbox"],
  run: sandbox,
  summary: "create|status|reset: a sandbox filled with sample data",
  help: { sandbox: SANDBOX_HELP },
  complete: { sandbox: ["create", "status", "reset"] },
};
