import { describe, expect, it } from "vitest";
import { run } from "../cli.ts";
import { importSegment } from "../import/segment.ts";
import { applyChanges, planAgainstLive } from "./client.ts";
import { formatPlan, parseConfig } from "./plan.ts";
import { parseYaml } from "./yaml.ts";

const yaml = `
# managed config
destinations:
  - name: hook
    catalogId: webhook
    config:
      url: "https://x.test/h"
sources:
  - name: web
    tags: [a, b]
`;

/** In-memory fake of the management API. */
function fake() {
  const db: Record<string, Record<string, unknown>[]> = { destinations: [], sources: [] };
  const log: string[] = [];
  const http = async (url: string, init?: { method?: string; body?: string }) => {
    const [kind = "", id] = (url.split("/api/v1/")[1] ?? "").split("/");
    const m = init?.method ?? "GET";
    log.push(`${m} ${kind}`);
    const body = init?.body ? JSON.parse(init.body) : undefined;
    if (m === "POST") db[kind]?.push({ id: `id${db[kind]?.length}`, ...body });
    if (m === "PUT" && db[kind]) {
      const i = db[kind].findIndex((r) => r.id === id);
      db[kind][i] = { ...db[kind][i], ...body };
    }
    return { ok: true, status: 200, json: async () => db[kind] ?? [] };
  };
  return { http, log };
}

describe("yaml", () => {
  it("parses maps, lists, flow and scalars", () => {
    expect(parseYaml(yaml)).toEqual({
      destinations: [{ name: "hook", catalogId: "webhook", config: { url: "https://x.test/h" } }],
      sources: [{ name: "web", tags: ["a", "b"] }],
    });
  });
});

describe("plan/apply", () => {
  it("is idempotent and shows field diffs", async () => {
    const { http, log } = fake();
    const api = { base: "http://x", http };
    const cfg = parseConfig(yaml);
    const first = await planAgainstLive(api, cfg, false);
    expect(first.map((c) => c.op)).toEqual(["create", "create"]);
    await applyChanges(api, first);
    expect(await planAgainstLive(api, cfg, false)).toEqual([]);
    const changed = parseConfig(yaml.replace("https://x.test/h", "https://x.test/2"));
    const upd = await planAgainstLive(api, changed, false);
    expect(formatPlan(upd)).toContain(
      'config: {"url":"https://x.test/h"} -> {"url":"https://x.test/2"}',
    );
    await applyChanges(api, upd);
    expect(await planAgainstLive(api, changed, false)).toEqual([]);
    expect(log.filter((l) => l.startsWith("PUT"))).toHaveLength(1);
  });
  it("prunes only with the flag", async () => {
    const { http } = fake();
    const api = { base: "http://x", http };
    await applyChanges(api, await planAgainstLive(api, parseConfig(yaml), false));
    const empty = parseConfig("sources: []");
    expect(await planAgainstLive(api, empty, false)).toEqual([]);
    expect((await planAgainstLive(api, empty, true))[0]?.op).toBe("delete");
  });
});

describe("import segment", () => {
  const ws = {
    sources: [{ name: "Web Site" }],
    destinations: [
      { name: "Hooks", metadata: { slug: "webhooks" }, settings: { url: "u", apiKey: "s" } },
      { name: "Mixpanel", metadata: { slug: "mixpanel" } },
    ],
    tracking_plans: [
      {
        name: "tp",
        rules: {
          events: [
            {
              name: "Order Done",
              rules: { properties: { properties: { properties: { id: { type: "string" } } } } },
            },
          ],
        },
      },
    ],
    audiences: [{ name: "VIPs", definition: { q: 1 } }],
    functions: [{}],
  };
  it("lists unmapped items", async () => {
    const r = importSegment(ws);
    expect(r.config.destinations).toEqual([
      { name: "hooks", catalogId: "webhook", config: { url: "u" } },
    ]);
    expect(r.config.schemas?.[0]?.name).toBe("order_done");
    expect(r.unmapped.join("\n")).toMatch(/mixpanel/);
    expect(r.unmapped.join("\n")).toMatch(/apiKey: secret/);
    expect(r.unmapped.join("\n")).toMatch(/audience VIPs/);
    expect(r.unmapped.join("\n")).toMatch(/functions/);
  });
  it("cli plan against missing --api errors", async () => {
    const e: string[] = [];
    expect(await run(["plan", "x"], { out: () => {}, err: (s) => e.push(s) })).toBe(1);
  });
});

import { expect as ex, it as it2 } from "vitest";
import { formatPlan as fp } from "./plan.ts";

it2("plan output redacts secret-like fields", () => {
  const out = fp([
    { op: "update", kind: "destinations", name: "d", fields: { apiKey: ["old", "new"] } },
  ]);
  ex(out).toContain("apiKey: *** -> ***");
  ex(out).not.toContain("new");
});
