import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checkEvent, loadFixtures } from "./dev.ts";
import { createDevEdge } from "./dev-edge.ts";
import { fromRecorded, isRecorded, type RecordedFixture, replayEnvelopes } from "./dev-fixture.ts";

// A parsed JSON body: JSON.parse answers `any`, and these tests read it by shape.
type Json = ReturnType<typeof JSON.parse>;

const recorded = (): RecordedFixture => ({
  version: 1,
  recordedAt: "2026-12-19T10:00:00Z",
  subject: "subject_1",
  events: [
    {
      eventId: "00000000-0000-4000-8000-000000000001",
      eventName: "page_view",
      occurredAt: "2000-01-01T00:00:00Z",
      subject: { anonymousId: "subject_1" },
      attributes: { path: "/pricing" },
    },
  ],
  profile: {
    subject: "subject_1",
    known: true,
    profileId: "profile_1",
    traits: { plan: "pro" },
    segments: [{ id: "vip", name: "VIP" }],
  },
  flags: [
    {
      key: "new-nav",
      enabled: true,
      default_variant: "on",
      variants: [{ key: "on", weight: 100, value: true }],
      rollout_pct: 100,
    },
  ],
  segments: ["vip"],
  recommendations: [{ slot: "home", items: [{ itemId: "sku-1", score: 0.9 }] }],
});

const edge = () => {
  const dev = createDevEdge({
    fixtures: fromRecorded(recorded()),
    config: { flags: [] },
    check: (ev) => checkEvent(ev, new Map(), false),
  });
  return (method: string, url: string, body?: unknown) => {
    const r = dev.handle({
      method,
      url,
      headers: {},
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, json: JSON.parse(String(r.body || "{}")) as Json };
  };
};

describe("recorded fixtures in bivrotha dev (DX-96)", () => {
  it("tells a recorded fixture from the dev edge's own map by version and recordedAt", () => {
    expect(isRecorded(recorded())).toBe(true);
    expect(isRecorded({ profiles: {} })).toBe(false);
    expect(isRecorded({ version: 1, events: [] })).toBe(false);
  });

  it("serves the recorded profile, its features and audience membership", () => {
    const call = edge();
    const p = call("GET", "/v1/profiles/subject_1");
    expect(p.status).toBe(200);
    expect(p.json).toMatchObject({
      subject: "subject_1",
      known: true,
      traits: { plan: "pro" },
      segments: [{ id: "vip" }],
    });
    expect(call("GET", "/v1/segments/vip/membership/subject_1").json.member).toBe(true);
    expect(call("GET", "/v1/segments/other/membership/subject_1").json.member).toBe(false);
    expect(call("GET", "/v1/profiles/subject_2").json.known).toBe(false);
  });

  it("serves the recorded flags and recommendations", () => {
    const call = edge();
    const flags = call("GET", "/v1/flags?subject=subject_1").json.flags as { key: string }[];
    expect(flags.map((f) => f.key)).toEqual(["new-nav"]);
    const r = call("POST", "/v1/recommend", { slot: "home", subject: "subject_1" });
    expect(r.json.items[0]).toMatchObject({ itemId: "sku-1" });
  });

  it("reads a recorded file through --fixtures", () => {
    const file = join(mkdtempSync(join(tmpdir(), "bv-rec-")), "f.json");
    writeFileSync(file, JSON.stringify(recorded()));
    expect(loadFixtures(file).profiles).toHaveProperty("subject_1");
  });

  it("turns the recorded events into envelopes the local edge accepts", () => {
    const call = edge();
    const [env] = replayEnvelopes(recorded());
    expect(env).toMatchObject({
      subject: { propertyIdScoped: "subject_1" },
      purposes: ["analytics"],
    });
    const r = call("POST", "/v1/batch", { events: replayEnvelopes(recorded()) });
    expect(r.status).toBe(202);
    expect(r.json.accepted).toBe(1);
  });
});
