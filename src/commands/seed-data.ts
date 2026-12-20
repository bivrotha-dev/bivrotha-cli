/**
 * The synthetic shop `bivrotha dev seed` writes (RC-88): a catalog and the sessions of people who
 * browse it, all from one seed so two runs give the same ids, prices and events. Pure: no clock
 * (the caller passes `now`), no network. The names and shapes follow data/sandbox/commerce.json, the
 * hosted sandbox's dataset; the CLI package cannot import the app, so the small tables are here.
 */

/** mulberry32: a small seeded generator. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const CATEGORIES: Record<string, string[]> = {
  shoes: ["sneaker", "boot", "sandal", "loafer"],
  coats: ["parka", "raincoat", "blazer", "vest"],
  dresses: ["midi dress", "wrap dress", "shirt dress", "slip dress"],
  bags: ["tote", "backpack", "satchel", "clutch"],
  accessories: ["scarf", "belt", "beanie", "watch"],
};
const BRANDS = ["Northfield", "Harbor & Pine", "Lumen", "Oak Row", "Tideline", "Marlow"];
const ADJECTIVES = ["classic", "everyday", "light", "waxed", "knit", "slim", "relaxed", "tailored"];
const COLORS = ["black", "navy", "olive", "sand", "rust", "grey"];
const DAY = 86_400_000;
const money = (amount: number, currency: string) => ({ amount: amount.toFixed(2), currency });

/** Prefix of every subject the seed writes: `--clean` removes exactly these. */
export const SEED_SUBJECT_PREFIX = "seed-";

export interface SeedItem {
  id: string;
  title: string;
  brand: string;
  category: string;
  price: number;
  currency: string;
  available: boolean;
  attributes: Record<string, string>;
}

export interface SeedEvent {
  subject: string;
  name: "item_viewed" | "item_added" | "purchase";
  at: number;
  attributes: Record<string, unknown>;
}

export interface SeedSession {
  subject: string;
  events: SeedEvent[];
}

const pick = <T>(r: () => number, a: readonly T[]): T => a[Math.floor(r() * a.length)] as T;

/** `n` items, ids `sku-0001`...: categories and brands cycle, the rest comes from the seed. */
export function seedItems(n: number, seed: number): SeedItem[] {
  const r = rng(seed);
  const cats = Object.keys(CATEGORIES);
  return Array.from({ length: n }, (_, i) => {
    const category = cats[i % cats.length] as string;
    const kind = pick(r, CATEGORIES[category] as string[]);
    const color = pick(r, COLORS);
    return {
      id: `sku-${String(i + 1).padStart(4, "0")}`,
      title: `${pick(r, ADJECTIVES)} ${color} ${kind}`,
      brand: BRANDS[i % BRANDS.length] as string,
      category,
      price: Math.round((5 + r() * 245) * 100) / 100,
      currency: "USD",
      // a few items are out of stock so the available filter has something to do
      available: r() > 0.05,
      attributes: { color },
    };
  });
}

/**
 * `n` sessions over the last 14 days: 3 to 12 `item_viewed`, about a third add one viewed item to
 * the cart and a third of those buy it. A person keeps to one or two categories, so there is a
 * taste to rank by.
 */
export function seedSessions(
  items: SeedItem[],
  n: number,
  seed: number,
  now: number,
): SeedSession[] {
  const r = rng(seed ^ 0x9e3779b9);
  const cats = [...new Set(items.map((i) => i.category))];
  return Array.from({ length: n }, (_, s) => {
    const subject = `${SEED_SUBJECT_PREFIX}${seed}-${String(s + 1).padStart(4, "0")}`;
    const liked = [pick(r, cats), pick(r, cats)];
    const pool = items.filter((i) => liked.includes(i.category));
    const views = 3 + Math.floor(r() * 10);
    let at = now - Math.floor(r() * 14 * DAY);
    const events: SeedEvent[] = [];
    const seen: SeedItem[] = [];
    for (let v = 0; v < views; v++) {
      const it = pick(r, r() < 0.8 && pool.length ? pool : items);
      at += 1000 + Math.floor(r() * 120_000);
      seen.push(it);
      events.push({
        subject,
        name: "item_viewed",
        at,
        attributes: { item_id: it.id, brand: it.brand, category: it.category },
      });
    }
    if (r() < 0.35) {
      const it = pick(r, seen);
      at += 30_000;
      events.push({
        subject,
        name: "item_added",
        at,
        attributes: {
          item_id: it.id,
          brand: it.brand,
          price: money(it.price, it.currency),
          quantity: 1,
        },
      });
      if (r() < 0.35) {
        at += 60_000;
        events.push({
          subject,
          name: "purchase",
          at,
          attributes: {
            order_id: `${subject}-order`,
            revenue: money(it.price, it.currency),
            items: [{ item_id: it.id, price: money(it.price, it.currency) }],
          },
        });
      }
    }
    return { subject, events };
  });
}
