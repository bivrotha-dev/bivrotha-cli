import { CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { listAll, listQuery } from "../resources.ts";
import type { Env } from "./env.ts";

export const INTERESTS_HELP = `bivrotha interests aliases list [--kind=<kind>] [--search q] [--limit n] [--all]
bivrotha interests aliases set <kind> <to> <from>...
bivrotha interests aliases rm <kind> <from>
bivrotha interests aliases apply [--wait] [--timeout seconds]
bivrotha interests normalize <kind> <value>...
  Interest values (docs/guides/profiles.md, Automatic interests). Every value is normalised the
  same way: Unicode NFKC, lower-case, "&" as " and ", punctuation dropped, spaces collapsed, at most
  64 bytes. A category path ("Shoes > Running") builds one interest per prefix.
  aliases set folds every <from> spelling onto <to> (up to 20,000 aliases per org); new events use
  it at once. aliases apply re-keys the profiles stored earlier as a job (--wait follows it).
  normalize shows what each value becomes, its canonical value and the nodes it would build.
  <kind> is brand, category, size or an item attribute name.`;

const enc = encodeURIComponent;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
type Job = { id?: string; jobId?: string; status?: string; error?: string | null };

export async function interests(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const sub = a.pos[1];
  if (sub === "normalize") {
    const kind = need(a, 2, "bivrotha interests normalize <kind> <value>...");
    const values = a.pos.slice(3);
    if (!values.length) throw usage("bivrotha interests normalize <kind> <value>...");
    return c.mgmt("POST", "interests/normalize", { body: { kind, values } });
  }
  if (sub !== "aliases") throw usage(INTERESTS_HELP);
  const verb = a.pos[2] ?? "list";
  if (verb === "list" || verb === "ls") {
    if (has(a, "--kind") && str(a, "--kind") === undefined) throw usage("--kind=<kind>");
    const q = { ...listQuery(a), kind: str(a, "--kind"), search: str(a, "--search") };
    return has(a, "--all")
      ? listAll(c, "interests/aliases", q, a, e.io.out)
      : c.mgmt("GET", "interests/aliases", { query: q });
  }
  if (verb === "set") {
    const what = "bivrotha interests aliases set <kind> <to> <from>...";
    const kind = need(a, 3, what);
    const to = need(a, 4, what);
    const from = a.pos.slice(5);
    if (!from.length) throw usage(what);
    return c.mgmt("PUT", "interests/aliases", { body: { kind, from, to } });
  }
  if (verb === "rm" || verb === "remove" || verb === "delete") {
    const what = "bivrotha interests aliases rm <kind> <from>";
    const kind = need(a, 3, what);
    const from = need(a, 4, what);
    return c.mgmt("DELETE", "interests/aliases", { query: { kind, from } });
  }
  if (verb === "apply") {
    const started = (await c.mgmt("POST", "interests/aliases/apply")) as Job;
    if (!has(a, "--wait")) return started;
    const id = started.jobId ?? started.id ?? "";
    const t = Number(str(a, "--timeout") ?? 300);
    if (!Number.isFinite(t) || t < 0) throw usage("--timeout <seconds>");
    const until = Date.now() + t * 1000;
    for (;;) {
      const job = (await c.mgmt("GET", `interests/aliases/apply/${enc(id)}`)) as Job;
      if (job.status === "succeeded") return job;
      if (job.status === "failed" || job.status === "cancelled")
        throw new CliError(`job ${id} ${job.status}${job.error ? `: ${job.error}` : ""}`);
      const left = until - Date.now();
      if (left <= 0)
        throw new CliError(
          `job ${id} is still ${job.status} after ${t} s (it keeps running)`,
          EXIT.UNAVAILABLE,
        );
      await sleep(Math.min(2000, left));
    }
  }
  throw usage(INTERESTS_HELP);
}

export const command: Command = {
  names: ["interests", "interest"],
  run: interests,
  summary: "aliases list|set|rm|apply, normalize: how interest values are spelled and folded",
  help: { interests: INTERESTS_HELP },
  complete: { interests: ["aliases", "normalize"] },
};
