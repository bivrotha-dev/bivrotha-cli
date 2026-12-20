import { has, need, str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

const USE = `bivrotha profile why-not <subject> <key> [--purpose p]
  Says why a key has no value for the person (GET /profiles/why-not). <key> is <section>.<name>:
  interest.<node>, segment.<id or name>, trait.<key>, prediction.<model>, computed.<name> or
  preference.<key>. Prints every reason that applies, the primary first: consent, held_out,
  disabled_aspect, quarantined, type_rejected, decayed, below_threshold, never_observed.
  A key that is present prints present true and no reasons.`;

/**
 * `profile why-not <subject> <key>` on the management API (PF-100). Not a command of its own:
 * `profile` (lookup.ts) passes the sub-command here.
 */
export async function profileWhyNot(e: Env): Promise<unknown> {
  const a = e.args;
  if (has(a, "--help", "-h")) return USE;
  const subject = need(a, 2, USE);
  const key = need(a, 3, USE);
  if (!/^[a-z]+\.[^*]+$/.test(key)) throw usage(`${USE}\n\nkey is <section>.<name> with no *`);
  const c = client(e.ctx(), e.fetch);
  return c.mgmt("GET", "profiles/why-not", {
    query: {
      subject,
      key,
      purpose: str(a, "--purpose") ?? "personalization",
      ...(c.ctx.property ? { property: c.ctx.property } : {}),
    },
  });
}
