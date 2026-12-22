import { describe, expect, it } from "vitest";
import { toConfig } from "../commands/config.ts";
import { yamlDoc } from "../output.ts";
import { type Api, applyChanges, fetchLive, planAgainstLive } from "./client.ts";
import { configFromRaw, formatPlan, plan } from "./plan.ts";
import { parseYaml } from "./yaml.ts";

/** In-memory management API for one plain collection (`sources`): the generic REST shape. */
function server(rows: Record<string, unknown>[] = []) {
  const log: string[] = [];
  let n = rows.length;
  const http: Api["http"] = async (url, i) => {
    const path = (url.split("/api/v1/")[1] ?? "").split("?")[0] ?? "";
    const m = i?.method ?? "GET";
    const b = i?.body ? JSON.parse(i.body) : undefined;
    log.push(`${m} ${path}`);
    const ok = (v: unknown) => ({ ok: true, status: 200, json: async () => v });
    if (path === "sources") {
      if (m === "GET") return ok(rows);
      rows.push({ id: `t${++n}`, ...b });
      return ok({});
    }
    const id = path.split("/")[1];
    if (path.startsWith("sources/")) {
      const at = rows.findIndex((r) => r.id === id);
      if (m === "PUT") rows[at] = { id, ...b };
      if (m === "DELETE") rows.splice(at, 1);
      return ok({});
    }
    return ok([]);
  };
  const api: Api = { base: "http://x", token: "t", org: "o", http };
  return { api, rows, log };
}

const t = (name: string, extra: Record<string, unknown> = {}) => ({
  name,
  kind: "server",
  tags: [],
  ...extra,
});

describe("renamedFrom: a rename is a move", () => {
  const live = { sources: [{ id: "t1", ...t("old") }] };

  it("plans one update of the live item, never a delete and a create", () => {
    const desired = configFromRaw({ sources: [t("new", { renamedFrom: "old" })] });
    const c = plan(desired, live, true);
    expect(c.map((x) => `${x.op} ${x.name}`)).toEqual(["update new"]);
    expect(c[0]?.movedFrom).toBe("old");
    expect(c[0]?.id).toBe("t1");
    expect(c[0]?.fields).toEqual({ name: ["old", "new"] });
    expect(c[0]?.desired).not.toHaveProperty("renamedFrom");
    expect(formatPlan(c)).toMatch(/sources\/new \(move from old\)/);
  });

  it("is idempotent: once the new name is live, the leftover renamedFrom changes nothing", () => {
    const desired = configFromRaw({ sources: [t("new", { renamedFrom: "old" })] });
    expect(plan(desired, { sources: [{ id: "t1", ...t("new") }] }, true)).toEqual([]);
  });

  it("creates when the old name is not live either", () => {
    const desired = configFromRaw({ sources: [t("new", { renamedFrom: "gone" })] });
    expect(plan(desired, live).map((x) => x.op)).toEqual(["create"]);
  });

  it("carries other edits with the move", () => {
    const desired = configFromRaw({
      sources: [t("new", { renamedFrom: "old", tags: ["x"] })],
    });
    expect(plan(desired, live)[0]?.fields).toEqual({
      name: ["old", "new"],
      tags: [[], ["x"]],
    });
  });

  it("apply renames the live row in place (same id)", async () => {
    const s = server([{ id: "t1", ...t("old") }]);
    const desired = configFromRaw({ sources: [t("new", { renamedFrom: "old" })] });
    await applyChanges(s.api, await planAgainstLive(s.api, desired, true));
    expect(s.rows).toEqual([{ id: "t1", ...t("new") }]);
    expect(s.log.filter((l) => /^(POST|DELETE)/.test(l))).toEqual([]);
    expect(await planAgainstLive(s.api, desired, true)).toEqual([]);
  });
});

describe("export -> apply to an empty org -> export", () => {
  it("gives the same files", async () => {
    const source = server([
      { id: "a", ...t("one", { tags: ["a"] }) },
      { id: "b", ...t("two", { tags: ["b"] }) },
    ]);
    const kinds = ["sources"] as const;
    const exportFiles = async (api: Api) => {
      const { config } = toConfig(await fetchLive(api, [...kinds]));
      return yamlDoc(config);
    };
    const first = await exportFiles(source.api);
    expect(first).toMatch(/name: one[\s\S]*name: two/);

    const empty = server();
    const desired = configFromRaw(parseYaml(first) as Record<string, unknown>);
    await applyChanges(empty.api, await planAgainstLive(empty.api, desired, false));
    expect(await exportFiles(empty.api)).toBe(first);
    // and the exported file is a fixed point: planning it against the source finds nothing to do
    expect(await planAgainstLive(source.api, desired, true)).toEqual([]);
  });
});
