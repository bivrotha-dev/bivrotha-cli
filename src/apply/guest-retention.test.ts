import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyChanges, planAgainstLive } from "./client.ts";
import { configFromRaw } from "./plan.ts";

/** A fake management API: one property and the identity rules, keeping what is sent. */
function fake() {
  const st = {
    properties: [{ id: "p1", name: "web", guestRetentionDays: null }] as Record<string, unknown>[],
    rules: null as Record<string, unknown> | null,
    log: [] as string[],
    bodies: [] as { path: string; body: Record<string, unknown> }[],
  };
  const http = async (url: string, i?: { method?: string; body?: string }) => {
    const path = (url.split("/api/v1/")[1] ?? "").split("?")[0] ?? "";
    const m = i?.method ?? "GET";
    const b = i?.body ? JSON.parse(i.body) : undefined;
    st.log.push(`${m} ${path}`);
    if (b) st.bodies.push({ path, body: b });
    const ok = (v: unknown, status = 200) => ({ ok: true, status, json: async () => v });
    if (path === "properties" && m === "GET") return ok(st.properties);
    if (path === "properties" && m === "POST") {
      st.properties.push({ id: "p2", name: b.name, guestRetentionDays: null });
      return ok({ id: "p2", name: b.name }, 201);
    }
    if (path.startsWith("properties/") && m === "PUT") {
      const p = st.properties.find((x) => x.id === path.split("/")[1]);
      if (p) p.guestRetentionDays = b.guestRetentionDays;
      return ok(p);
    }
    if (path === "identity/rules" && m === "GET") return ok({ rules: st.rules, merges: [] });
    if (path === "identity/rules" && m === "POST") {
      st.rules = { version: 2, sharedDeviceWeight: 0.5, ...b };
      return ok(st.rules);
    }
    return ok([]);
  };
  return { st, http };
}
const api = (http: never) => ({ base: "http://x", org: "o1", http });
type Cfg = ReturnType<typeof configFromRaw>;
const plan = (f: ReturnType<typeof fake>, cfg: Cfg) =>
  planAgainstLive(api(f.http as never), cfg, false);
const apply = async (f: ReturnType<typeof fake>, cfg: Cfg) =>
  applyChanges(api(f.http as never), await plan(f, cfg));

describe("config as code: guest retention and shared-device weight", () => {
  it("sets guestRetentionDays on an existing property and is then idempotent", async () => {
    const f = fake();
    const cfg = configFromRaw({ properties: [{ name: "web", guestRetentionDays: 90 }] });
    expect((await plan(f, cfg)).map((c) => `${c.op} ${c.kind}`)).toEqual(["update properties"]);
    await apply(f, cfg);
    expect(f.st.properties[0]?.guestRetentionDays).toBe(90);
    expect(await plan(f, cfg)).toEqual([]);
  });

  it("a new property gets it with an update right after the create", async () => {
    const f = fake();
    const cfg = configFromRaw({ properties: [{ name: "shop", guestRetentionDays: 180 }] });
    await apply(f, cfg);
    expect(f.st.log).toContain("POST properties");
    expect(f.st.log).toContain("PUT properties/p2");
    expect(f.st.properties.find((p) => p.id === "p2")?.guestRetentionDays).toBe(180);
  });

  it("sends sharedDeviceWeight with the rules, and leaves it out when the file has none", async () => {
    const f = fake();
    const withWeight = configFromRaw({
      identityRules: { priority: ["account_id"], sharedDeviceWeight: 0.3 },
    });
    await apply(f, withWeight);
    expect(f.st.rules?.sharedDeviceWeight).toBe(0.3);
    expect(await plan(f, withWeight)).toEqual([]);
    const without = configFromRaw({ identityRules: { priority: ["contact_token"] } });
    await apply(f, without);
    const sent = f.st.bodies.filter((b) => b.path === "identity/rules").at(-1)?.body;
    expect(sent).toEqual({ priority: ["contact_token"], limits: {} });
  });

  it("the schema names both fields with their bounds", () => {
    const schema = JSON.parse(readFileSync("schema/config.v1.json", "utf8"));
    expect(schema.properties.properties.items.properties.guestRetentionDays).toMatchObject({
      type: ["integer", "null"],
      minimum: 1,
      maximum: 395,
    });
    expect(schema.properties.identityRules.properties.sharedDeviceWeight).toMatchObject({
      type: "number",
      minimum: 0,
      maximum: 1,
    });
  });
});
