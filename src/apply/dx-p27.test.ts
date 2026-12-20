import { writeFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { run } from "../cli.ts";
import { type Api, fetchState, fetchStateRows, foreignNotes } from "./client.ts";

/** DX-71: Terraform and Pulumi register what they manage in /config/state; the CLI leaves those rows alone. */

const rows = [
  { kind: "audiences", name: "vip", digest: "t1", source: "terraform", tool: "terraform" },
  { kind: "flags", name: "p1/checkout", digest: "p1", source: "pulumi:acme/prod", tool: "pulumi" },
  { kind: "audiences", name: "mine", digest: "c1", source: "bivrotha.yaml", tool: "config" },
];

const api = (state: unknown): Api => ({
  base: "http://x",
  org: "o1",
  http: async () => ({ ok: true, status: 200, json: async () => state }),
});

describe("fetchState ignores the rows of Terraform and Pulumi", () => {
  it("keeps only the digests of what the CLI applied", async () => {
    expect([...(await fetchState(api(rows)))]).toEqual([["audiences/mine", "c1"]]);
  });

  it("lists the foreign rows with their tool", async () => {
    const { state, foreign } = await fetchStateRows(api(rows));
    expect([...state.keys()]).toEqual(["audiences/mine"]);
    expect([...foreign]).toEqual([
      ["audiences/vip", "terraform"],
      ["flags/p1/checkout", "pulumi"],
    ]);
  });

  it("treats a source that only starts with the word as the CLI's", async () => {
    const { foreign } = await fetchStateRows(
      api([{ kind: "audiences", name: "x", digest: "d", source: "terraformer.yaml" }]),
    );
    expect(foreign.size).toBe(0);
  });

  it("works against a server that has no config state", async () => {
    const http: Api["http"] = async () => ({ ok: false, status: 404, json: async () => ({}) });
    const { state, foreign } = await fetchStateRows({ base: "http://x", org: "o1", http });
    expect(state.size + foreign.size).toBe(0);
  });
});

describe("foreignNotes", () => {
  it("names each item the file defines that another tool manages", () => {
    const foreign = new Map([
      ["audiences/vip", "terraform"],
      ["flags/p1/checkout", "pulumi"],
    ]);
    const desired = {
      audiences: [{ name: "vip" }, { name: "mine" }],
      flags: [{ name: "checkout", propertyId: "p1" }],
    };
    expect(foreignNotes(desired, foreign)).toEqual([
      expect.stringMatching(/^audiences\/vip is managed by terraform/),
      expect.stringMatching(/^flags\/p1\/checkout is managed by pulumi/),
    ]);
    expect(foreignNotes({ audiences: [{ name: "mine" }] }, foreign)).toEqual([]);
  });
});

describe("plan warns about an item Terraform manages", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("prints `sources/web is managed by terraform` and does not count it as drift", async () => {
    vi.stubGlobal("fetch", async (url: string) => {
      const path = (url.split("/api/v1/")[1] ?? "").split("?")[0];
      const ok = (j: unknown) => ({ ok: true, status: 200, json: async () => j });
      if (path === "config/state")
        return ok([
          { kind: "sources", name: "web", digest: "not-the-cli-digest", source: "terraform" },
        ]);
      if (path === "sources") return ok([{ id: "s1", name: "web" }]);
      if (path === "config/policy") return ok({ requireApproval: false, sensitiveKinds: [] });
      return ok([]);
    });
    const file = "/tmp/__dx_p27_plan_test.yaml";
    writeFileSync(file, "sources:\n  - name: web\n");
    const out: string[] = [];
    const err: string[] = [];
    await run(["plan", file, "--api", "http://x", "--org", "o1"], {
      out: (s: string) => void out.push(s),
      err: (s: string) => void err.push(s),
    });
    expect(out.join("")).toContain("sources/web is managed by terraform");
    expect(err.join("")).not.toMatch(/edited outside config/);
  });
});
