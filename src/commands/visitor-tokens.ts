import { need, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const VISITOR_TOKENS_HELP = `bivrotha visitor-tokens revoke <subject>
  Revoke every visitor token issued so far for one anonymous id (anon:<id> or <id>), with the
  property secret (DELETE /v1/visitor-tokens). Tokens minted after this work. Erasing a person
  or withdrawing all their consent does it on its own. Prints {subject, revokedAt, requestId}.`;

/** `visitor-tokens revoke <subject>`: DELETE /v1/visitor-tokens?subject= on the edge. */
export function visitorTokens(e: Env): Promise<unknown> {
  const a = e.args;
  if (need(a, 1, VISITOR_TOKENS_HELP) !== "revoke") throw usage(VISITOR_TOKENS_HELP);
  const subject = need(a, 2, VISITOR_TOKENS_HELP);
  return client(e.ctx(), e.fetch).edge("DELETE", "v1/visitor-tokens", { query: { subject } });
}

export const command: Command = {
  names: ["visitor-tokens", "visitor-token"],
  run: visitorTokens,
  summary: "visitor-tokens revoke <subject>  revoke a visitor's tokens (erase and reset do it too)",
  help: { "visitor-tokens": VISITOR_TOKENS_HELP },
  complete: { "visitor-tokens": ["revoke"] },
};
