import { CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const SANDBOX_HELP = `bivrotha sandbox create --seed commerce|saas [--name <label>] [--expires <days>] [--wait]
bivrotha sandbox status [--org <id>]
bivrotha sandbox reset [--seed commerce|saas] [--org <id>] [--wait]
bivrotha sandbox seed --property <id> [--scenario marketplace|storefront|subscription|mobile_app]
                      [--subjects 10..2000] [--days 1..90] [--seed <n>] [--wait] [--timeout <s>]
bivrotha sandbox clear --property <id> [--wait] [--timeout <s>]
  A sandbox with data in it: a throwaway org filled with 300 profiles, 2,000 events, a catalog,
  4 audiences and 3 flags, built through the real pipeline.
  create  makes the org, its key and a token bound to it (shown once) and starts the seed.
  status  shows the seed's status (running, ready, failed) and its counts.
  reset   removes the sandbox's data and seeds it again (--seed switches dataset).
  --wait  polls until the seed is ready (at most 300 s; exit 6 when it is still running).
  seed    fills a property whose environment is dev with realistic, labelled traffic (people on two
          devices, a shared device, purchases and refunds) through the normal ingest path; the
          answer has the jobId and the exact estimate. Same seed, same ids: a second run adds nothing.
          With --wait it follows the job (at most --timeout seconds, default 1800; exit 6 when it
          is still running).
  clear   removes what the seeds of that property made (events and the seeded people).`;

const SEEDS = ["commerce", "saas"];
const SCENARIOS = ["marketplace", "storefront", "subscription", "mobile_app"];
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

type JobState = { status?: string; error?: string | null; progress?: Record<string, unknown> };

/** An integer flag within [min, max], or undefined when it is not given. */
function intFlag(e: Env, flag: string, min: number, max: number): number | undefined {
  const v = str(e.args, flag);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max)
    throw new CliError(`${flag} must be a whole number from ${min} to ${max}`, EXIT.USAGE);
  return n;
}

/** Polls GET /jobs/{id} until it has ended; the job, or a CliError when it failed or ran out of time. */
async function waitJob(e: Env, jobId: string): Promise<unknown> {
  const c = client(e.ctx(), e.fetch);
  const limit = intFlag(e, "--timeout", 1, 86_400) ?? 1800;
  const until = Date.now() + limit * 1000;
  for (;;) {
    const job = (await c.mgmt("GET", `jobs/${encodeURIComponent(jobId)}`)) as JobState;
    if (job.status === "succeeded") return job;
    if (job.status === "failed" || job.status === "cancelled")
      throw new CliError(`job ${jobId} ${job.status}${job.error ? `: ${job.error}` : ""}`);
    if (Date.now() >= until)
      throw new CliError(
        `job ${jobId} is still ${job.status} after ${limit} s (it keeps running: bivrotha jobs get ${jobId})`,
        EXIT.UNAVAILABLE,
      );
    await sleep(3000);
  }
}

/** `sandbox seed` and `sandbox clear`: POST and DELETE /sandbox/seed on a dev property (EV-110). */
async function trafficSeed(e: Env, sub: "seed" | "clear"): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const propertyId = str(a, "--property") ?? c.ctx.property;
  if (!propertyId) throw usage(SANDBOX_HELP);
  let out: unknown;
  if (sub === "clear") {
    out = await c.mgmt("DELETE", "sandbox/seed", { query: { propertyId } });
  } else {
    const scenario = str(a, "--scenario");
    if (scenario !== undefined && !SCENARIOS.includes(scenario))
      throw new CliError(`--scenario must be one of ${SCENARIOS.join(", ")}`, EXIT.USAGE);
    const subjects = intFlag(e, "--subjects", 10, 2000);
    const days = intFlag(e, "--days", 1, 90);
    const seed = intFlag(e, "--seed", 0, 2_147_483_647);
    out = await c.mgmt("POST", "sandbox/seed", {
      body: {
        propertyId,
        ...(scenario ? { scenario } : {}),
        ...(subjects !== undefined ? { subjects } : {}),
        ...(days !== undefined ? { days } : {}),
        ...(seed !== undefined ? { seed } : {}),
      },
    });
  }
  const jobId = (out as { jobId?: string } | null)?.jobId;
  if (!has(a, "--wait") || !jobId) return out;
  return { ...(out as object), job: await waitJob(e, jobId) };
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
  if (sub === "seed" || sub === "clear") return trafficSeed(e, sub);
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
  summary: "create|status|reset|seed|clear: a sandbox, or a dev property, filled with sample data",
  help: { sandbox: SANDBOX_HELP },
  complete: { sandbox: ["create", "status", "reset", "seed", "clear"] },
};
