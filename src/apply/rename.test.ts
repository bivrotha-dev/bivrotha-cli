import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { run } from "../cli.ts";
import { adapter, KINDS } from "./kinds.ts";
import { configFromRaw } from "./plan.ts";
import { RENAMEABLE } from "./rename.ts";

const SPEC = fileURLToPath(new URL("../../../openapi/management.json", import.meta.url));
// the published CLI mirror has no management OpenAPI next to it; the monorepo always does
const haveSpec = existsSync(SPEC);

type Obj = Record<string, unknown>;
const spec: {
  paths: Record<string, Record<string, Obj>>;
  components: { schemas: Record<string, Obj> };
} = haveSpec ? JSON.parse(readFileSync(SPEC, "utf8")) : { paths: {}, components: { schemas: {} } };

/** The properties of a schema, following $ref and allOf. */
function propsOf(s: unknown): Set<string> {
  const out = new Set<string>();
  const walk = (x: unknown) => {
    if (!x || typeof x !== "object") return;
    const o = x as Obj;
    if (typeof o.$ref === "string") walk(spec.components.schemas[o.$ref.split("/").pop() ?? ""]);
    for (const a of (o.allOf as unknown[]) ?? []) walk(a);
    for (const k of Object.keys((o.properties as Obj) ?? {})) out.add(k);
  };
  walk(s);
  return out;
}

/** Does the management API take `name` on this operation's request body? */
function apiTakesName(method: string, path: string): boolean {
  const norm = (p: string) => p.replace(/\{[^}]*\}/g, "{}");
  const key = Object.keys(spec.paths).find((p) => norm(p) === norm(`/${path}`));
  const op = key ? spec.paths[key]?.[method.toLowerCase()] : undefined;
  const body = (op?.requestBody as Obj | undefined)?.content as Obj | undefined;
  return propsOf((body?.["application/json"] as Obj | undefined)?.schema).has("name");
}

/**
 * What the adapter does on an update of a live item whose name changed, and whether the API takes
 * it: a PUT or PATCH addressed by the live id that sends the new name, to an operation with `name`.
 */
async function renameable(kind: (typeof KINDS)[number]): Promise<{ ok: boolean; why: string }> {
  const a = adapter(kind);
  if (a.key({ name: "x" } as never) !== "x") return { ok: false, why: "identity is not the name" };
  // the id of a transformation is its name (rows are versions of it): PUT /transformations/{id} answers 400
  // name_mismatch to a body that names another, which the live round trip (tests/e2e) shows
  if (kind === "transformations") return { ok: false, why: "the id is the name" };
  const live = { id: "L1", name: "old", propertyId: "P1", property: "P1" };
  const calls: { m: string; p: string; b: unknown }[] = [];
  const ctx = {
    call: async (m: string, p: string, b?: unknown) => {
      calls.push({ m, p, b });
      return m === "GET" ? Object.assign([live], live) : {};
    },
    props: new Map([["P1", "P1"]]),
  };
  try {
    await a.update(
      ctx as never,
      { name: "new", property: "P1", propertyId: "P1" } as never,
      live as never,
    );
  } catch (e) {
    return { ok: false, why: `update needs more than a name: ${String(e).slice(0, 80)}` };
  }
  const w = calls.find(
    (c) =>
      (c.m === "PUT" || c.m === "PATCH") &&
      /(^|[/=])L1($|[?&])/.test(c.p) &&
      (c.b as { name?: string } | undefined)?.name === "new",
  );
  if (!w) return { ok: false, why: "update is not a PUT/PATCH by id that sends the name" };
  const path = w.p.split("?")[0]?.replace("L1", "{id}") ?? "";
  return apiTakesName(w.m, path)
    ? { ok: true, why: `${w.m} ${path}` }
    : { ok: false, why: `${w.m} ${path} has no name in the OpenAPI` };
}

describe.skipIf(!haveSpec)("which kinds can be renamed in place", () => {
  it.each([...KINDS])("%s", async (kind) => {
    const r = await renameable(kind);
    expect(RENAMEABLE.has(kind), `${kind}: ${r.why}`).toBe(r.ok);
  });

  it("lists no kind that does not exist", () => {
    for (const k of RENAMEABLE) expect(KINDS as readonly string[]).toContain(k);
  });
});

describe("renamedFrom on a kind that cannot be renamed", () => {
  it("is refused with the reason and the way out", () => {
    expect(() =>
      configFromRaw({ flags: [{ name: "a", property: "web", renamedFrom: "b" }] }),
    ).toThrow(
      /flags\/a: renamedFrom is not supported for flags.*--prune.*Renameable kinds: properties/s,
    );
    expect(() => configFromRaw({ identityRules: { renamedFrom: "x" } })).toThrow(/not supported/);
  });

  it("fails `config validate` (exit 5) naming the item, before anything is sent", async () => {
    const d = mkdtempSync(join(tmpdir(), "bv-rn-"));
    const f = join(d, "c.yaml");
    writeFileSync(f, "flags:\n  - name: a\n    property: web\n    renamedFrom: b\n");
    const err: string[] = [];
    const code = await run(
      ["config", "validate", f],
      { out: () => {}, err: (s) => void err.push(s) },
      {
        env: { BIVROTHA_CONFIG_DIR: d },
        dir: d,
      },
    );
    expect(code).toBe(5);
    expect(err.join("")).toMatch(/renamedFrom is not supported for flags/);
  });

  it("is accepted for a kind that can be renamed", () => {
    expect(() => configFromRaw({ audiences: [{ name: "a", renamedFrom: "b" }] })).not.toThrow();
  });
});
