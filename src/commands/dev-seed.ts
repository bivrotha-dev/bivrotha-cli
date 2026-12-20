import { CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client, envelope } from "../http.ts";
import type { Env } from "./env.ts";
import { type SeedItem, seedItems, seedSessions } from "./seed-data.ts";

export const DEV_SEED_HELP = `bivrotha dev seed [--catalog seed] [--items 200] [--sessions 300] [--seed 1] [--property <id>] [--clean]
  Fills a dev or test-mode property with a made-up shop so recommendations have something to rank
  before there is traffic: --items catalog items (PUT /catalogs/items), --sessions people who each
  record consent, view 3 to 12 items, and some add to the cart and buy, over the last 14 days (events
  sent with your server key), then folds the sessions into the recommendation signals
  (POST /catalogs/fold) and prints a recommend command per strategy.
  The same --seed always writes the same items and events. Needs a server key (bvk_ secret) for the property.
  A property that is not dev or test mode is refused: nothing is written.
  --clean deletes the catalog and erases the seeded subjects (their ids start "seed-"): consent withdrawn, profile and events erased.`;

const MAX_ITEMS = 5000;
const MAX_SESSIONS = 2000;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

function count(e: Env, flag: string, dflt: number, max: number): number {
  const v = str(e.args, flag);
  if (v === undefined) return dflt;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1 || n > max)
    throw new CliError(`${flag} must be a whole number from 1 to ${max}`, EXIT.USAGE);
  return n;
}

/** The fold is limited to one run a minute: wait the `retryAfter` the 429 names, once. */
async function fold(c: ReturnType<typeof client>, e: Env): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await c.mgmt("POST", "catalogs/fold", { body: {} });
      return;
    } catch (err) {
      const wait = err instanceof CliError ? err.retryAfter : undefined;
      if (!wait || attempt > 0) throw err;
      e.io.err(`fold is rate limited: waiting ${wait}s\n`);
      await sleep(wait * 1000);
    }
  }
}

/** `dev seed` (RC-88). */
export async function devSeed(e: Env, settleMs = 8000): Promise<unknown> {
  const a = e.args;
  if (a.pos.length > 2) throw usage(DEV_SEED_HELP);
  const catalog = str(a, "--catalog") ?? "seed";
  const items = count(e, "--items", 200, MAX_ITEMS);
  const sessions = count(e, "--sessions", 300, MAX_SESSIONS);
  const seed = Number(str(a, "--seed") ?? 1);
  if (!Number.isInteger(seed) || seed < 0)
    throw new CliError("--seed must be a whole number", EXIT.USAGE);
  const c = client(e.ctx(), e.fetch);
  const property = c.ctx.property;
  if (!property)
    throw usage(
      `${DEV_SEED_HELP}\n  --property <id> (or BIVROTHA_PROPERTY_ID) names the property.`,
    );

  // refuse anything that is not a dev or test property before a single write
  const p = (await c.mgmt("GET", `properties/${encodeURIComponent(property)}`)) as {
    environment?: string;
    testMode?: boolean;
  } | null;
  if (!p || (p.environment === "prod" && !p.testMode))
    throw new CliError(
      `property ${property} is a live property (environment ${p?.environment ?? "unknown"}, test mode off): dev seed only writes to a dev or test-mode property`,
      EXIT.INVALID,
    );

  const all = seedItems(items, seed);
  const people = seedSessions(all, sessions, seed, Date.now());

  if (has(a, "--clean")) {
    await c.mgmt("DELETE", "catalogs", { query: { name: catalog } });
    // the same call as `bivrotha consent revoke --erase`: withdraws consent and erases the profile and events
    for (const s of people)
      await c.edge("DELETE", `v1/consent/${encodeURIComponent(s.subject)}`, {
        query: { erase: "true" },
      });
    return { cleaned: { catalog, subjects: people.length } };
  }

  await c.mgmt("PUT", "catalogs", {
    body: { name: catalog, description: "Made-up shop written by bivrotha dev seed" },
  });
  for (let i = 0; i < all.length; i += 1000)
    await c.mgmt("PUT", "catalogs/items", {
      body: { catalog, items: all.slice(i, i + 1000).map(toItem) },
    });

  let events = 0;
  for (const s of people) {
    // the person says yes before anything is recorded about them
    await c.edge("PUT", `v1/consent/${encodeURIComponent(s.subject)}`, {
      body: { grant: ["PURPOSE_ANALYTICS", "PURPOSE_PERSONALIZATION"], noticeVersion: "dev-seed" },
    });
  }
  const rows = people.flatMap((s) =>
    s.events.map((ev) => ({
      ...envelope(ev.name, ev.attributes, {
        subject: s.subject,
        purposes: ["PURPOSE_ANALYTICS", "PURPOSE_PERSONALIZATION"],
      }),
      occurredAt: new Date(ev.at).toISOString(),
    })),
  );
  for (let i = 0; i < rows.length; i += 500) {
    const r = (await c.edge("POST", "v1/import", { body: { events: rows.slice(i, i + 500) } })) as {
      accepted?: number;
    } | null;
    events += r?.accepted ?? 0;
  }

  // the engine records the batch a moment after /v1/import answers, and the fold only reads recorded rows
  await sleep(settleMs);
  await fold(c, e);

  const who = people[0]?.subject ?? "seed-1-0001";
  const anchor = all[0]?.id ?? "sku-0001";
  const call = (extra: string) =>
    `bivrotha recommend ${who} --catalog ${catalog}${extra} --limit 6`;
  return {
    property,
    catalog,
    items: all.length,
    sessions: people.length,
    events,
    next: [
      call(" --strategy for_you"),
      call(` --strategy similar --item ${anchor}`),
      call(" --strategy popular"),
      call(" --strategy trending"),
      call(" --strategy recently_viewed"),
      call(` --strategy viewed_together --item ${anchor}`),
      call(` --strategy bought_together --item ${anchor}`),
    ],
  };
}

function toItem(i: SeedItem) {
  return {
    id: i.id,
    title: i.title,
    brand: i.brand,
    category: i.category,
    price: i.price,
    currency: i.currency,
    available: i.available,
    attributes: i.attributes,
  };
}

export const command: Command = {
  names: ["dev"],
  when: (a) => a.pos[1] === "seed",
  summary: "dev seed: fill a dev or test property with a made-up shop to try recommendations",
  help: { "dev seed": DEV_SEED_HELP },
  run: (e) => devSeed(e),
};
