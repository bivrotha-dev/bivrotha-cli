import { need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const EMBED_TOKEN_HELP = `bivrotha embed-token mint <origin> --group <owner> <slot>... [--ttl <seconds>]
  Mint an embed token (POST /v1/embed-tokens, with the property secret) for recommendations on a
  page of a site you do not own. <origin> is https://host[:port]; the token works only from that
  origin, only for the listed slots, and shows only the items of --group. --ttl is 60 to 2592000
  seconds (default 86400). The token is printed once: hand it to whoever places the embed.`;

/** `embed-token mint <origin> --group g <slot>...`: POST /v1/embed-tokens on the edge. */
export function embedToken(e: Env): Promise<unknown> {
  const a = e.args;
  if (need(a, 1, EMBED_TOKEN_HELP) !== "mint") throw usage(EMBED_TOKEN_HELP);
  const origin = need(a, 2, EMBED_TOKEN_HELP);
  const group = str(a, "--group");
  const slots = a.pos.slice(3);
  if (!group || !slots.length) throw usage(EMBED_TOKEN_HELP);
  const ttl = str(a, "--ttl");
  return client(e.ctx(), e.fetch).edge("POST", "v1/embed-tokens", {
    body: { origin, group, slots, ...(ttl ? { ttlSeconds: Number(ttl) } : {}) },
  });
}

export const command: Command = {
  names: ["embed-token", "embed-tokens"],
  run: embedToken,
  summary: "embed-token mint <origin> --group <g> <slot>...  a token for an embed on another site",
  help: { "embed-token": EMBED_TOKEN_HELP },
  complete: { "embed-token": ["mint"] },
};
