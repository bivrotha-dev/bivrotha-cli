import { type Args, need, str, usage } from "../args.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const ENTRIES_HELP = `bivrotha preferences add <subject> <key> <value|value:weight>... [--ttl-days N] [--expires-at ISO] [--note n]
bivrotha preferences remove <subject> <key> <value>...
bivrotha preferences hidden <subject> [--limit N] [--cursor c]
  add and remove change a list preference without sending the whole list. A value may carry a
  strength: followed_sellers s1:0.5 (0..1, default 1). --expires-at and --note apply to every value
  given. hidden_items is the hide list (item ids the person dismissed): an entry lasts --ttl-days
  (default 90, at most 365). A list past its cap (100 entries, 10,000 for hidden_items) loses its
  oldest entries and the answer's warnings says so. Seller keys: hidden_sellers, followed_sellers.`;

/** The words `preferences` hands to this file. */
export const ENTRY_VERBS = ["add", "remove", "hidden"];

/** `value` or `value:weight` to an entry; a weight must be a number from 0 to 1. */
export function entryOf(word: string, a: Args): string | Record<string, unknown> {
  const i = word.lastIndexOf(":");
  const w = i > 0 && /^\d*\.?\d+$/.test(word.slice(i + 1)) ? Number(word.slice(i + 1)) : undefined;
  const value = w === undefined ? word : word.slice(0, i);
  const expiresAt = str(a, "--expires-at");
  const note = str(a, "--note");
  if (w !== undefined && w > 1) throw usage("a weight is a number from 0 to 1 (value:0.5)");
  if (w === undefined && expiresAt === undefined && note === undefined) return value;
  return {
    value,
    ...(w === undefined ? {} : { weight: w }),
    ...(expiresAt === undefined ? {} : { expiresAt }),
    ...(note === undefined ? {} : { note }),
  };
}

export async function preferenceEntries(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const verb = a.pos[1];
  const subject = need(a, 2, `bivrotha preferences ${verb} <subject>`);
  if (verb === "hidden")
    return c.mgmt("GET", "profiles/preferences", {
      query: { subject, hiddenItems: "1", limit: str(a, "--limit"), cursor: str(a, "--cursor") },
    });
  const key = need(a, 3, `bivrotha preferences ${verb} <subject> <key> <value>...`);
  const words = a.pos.slice(4);
  if (!words.length) throw usage(`bivrotha preferences ${verb} <subject> <key> <value>...`);
  const ttl = str(a, "--ttl-days");
  if (ttl !== undefined && !/^\d+$/.test(ttl)) throw usage("--ttl-days is a whole number of days");
  const body =
    verb === "add"
      ? {
          add: { [key]: words.map((w) => entryOf(w, a)) },
          ...(ttl ? { ttlDays: Number(ttl) } : {}),
        }
      : { remove: { [key]: words } };
  return c.mgmt("PATCH", "profiles/preferences", { query: { subject }, body });
}
