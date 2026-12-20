import { describe, expect, it, vi } from "vitest";
import { parseArgs } from "../args.ts";
import { devSeed } from "./dev-seed.ts";
import type { Env } from "./env.ts";
import { seedItems, seedSessions } from "./seed-data.ts";

/** An Env whose calls go to a recording fake fetch; `property` is what GET /properties/{id} says. */
function env(argv: string[], property: unknown) {
  const calls: { method: string; url: string; body?: unknown }[] = [];
  const fetch = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({
      method: init?.method ?? "GET",
      url: u,
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
    });
    if (u.includes("/api/v1/properties/")) return Response.json(property);
    if (u.includes("/v1/import")) return Response.json({ accepted: 500 });
    return Response.json({});
  });
  const e = {
    args: parseArgs(argv),
    fetch,
    ctx: () => ({
      apiUrl: "http://a",
      edgeUrl: "http://e",
      token: "tok",
      property: "prop_1",
      apiKey: "bvk_x",
      dryRun: false,
    }),
    io: { out: () => {}, err: () => {} },
  } as unknown as Env;
  return { e, calls };
}

describe("dev seed (RC-88)", () => {
  it("refuses a live property before writing anything", async () => {
    const { e, calls } = env(["dev", "seed"], { environment: "prod", testMode: false });
    await expect(devSeed(e)).rejects.toMatchObject({ code: 5 });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("GET");
  });

  it("writes the catalog, consent, events and the fold on a dev property", async () => {
    const { e, calls } = env(["dev", "seed", "--items", "10", "--sessions", "3", "--seed", "7"], {
      environment: "dev",
      testMode: false,
    });
    const out = (await devSeed(e, 0)) as { items: number; sessions: number; next: string[] };
    expect(out.items).toBe(10);
    expect(out.sessions).toBe(3);
    expect(out.next[0]).toMatch(
      /^bivrotha recommend seed-7-0001 --catalog seed --strategy for_you/,
    );
    const urls = calls.map((c) => `${c.method} ${c.url.replace(/^http:\/\/[ae]/, "")}`);
    expect(urls).toContain("PUT /api/v1/catalogs/items");
    expect(urls.filter((u) => u.startsWith("PUT /v1/consent/"))).toHaveLength(3);
    expect(urls).toContain("POST /v1/import");
    expect(out.next.some((n) => n.includes("--strategy viewed_together --item "))).toBe(true);
    expect(out.next.some((n) => n.includes("--strategy bought_together --item "))).toBe(true);
    expect(urls.at(-1)).toBe("POST /api/v1/catalogs/fold");
  });

  it("--clean deletes the catalog and erases each seeded subject with its consent", async () => {
    const { e, calls } = env(["dev", "seed", "--sessions", "2", "--clean"], {
      environment: "dev",
    });
    await devSeed(e, 0);
    expect(calls.filter((c) => c.method === "DELETE").map((c) => c.url)).toEqual([
      expect.stringContaining("/api/v1/catalogs?"),
      expect.stringMatching(/\/v1\/consent\/seed-1-0001\?erase=true$/),
      expect.stringMatching(/\/v1\/consent\/seed-1-0002\?erase=true$/),
    ]);
  });

  it("waits the 429's structured retryAfter and folds again", async () => {
    vi.useFakeTimers();
    try {
      const { e, calls } = env(["dev", "seed", "--items", "5", "--sessions", "1"], {
        environment: "dev",
      });
      const inner = e.fetch;
      let folds = 0;
      (e as { fetch: unknown }).fetch = vi.fn(async (u: string, i?: RequestInit) => {
        if (String(u).includes("catalogs/fold") && folds++ === 0)
          return Response.json({ error: "rate_limited", retryAfter: 3 }, { status: 429 });
        return inner(u, i);
      });
      const p = devSeed(e, 0);
      await vi.advanceTimersByTimeAsync(4000);
      await p;
      expect(folds).toBe(2);
      expect(calls.filter((c) => c.url.includes("catalogs/fold"))).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects a count out of range", async () => {
    await expect(devSeed(env(["dev", "seed", "--items", "0"], {}).e)).rejects.toMatchObject({
      code: 2,
    });
  });
});

describe("seed data", () => {
  it("is the same for the same seed and differs for another", () => {
    const now = Date.UTC(2026, 11, 1);
    const a = seedSessions(seedItems(50, 1), 20, 1, now);
    expect(seedSessions(seedItems(50, 1), 20, 1, now)).toEqual(a);
    expect(seedSessions(seedItems(50, 2), 20, 2, now)).not.toEqual(a);
    expect(seedItems(50, 1)).toEqual(seedItems(50, 1));
  });

  it("each session views 3 to 12 items and only buys what it carted", () => {
    const items = seedItems(60, 3);
    for (const s of seedSessions(items, 100, 3, Date.UTC(2026, 11, 1))) {
      const views = s.events.filter((x) => x.name === "item_viewed");
      expect(views.length).toBeGreaterThanOrEqual(3);
      expect(views.length).toBeLessThanOrEqual(12);
      const carted = s.events.find((x) => x.name === "item_added");
      if (s.events.some((x) => x.name === "purchase")) expect(carted).toBeDefined();
    }
  });
});
