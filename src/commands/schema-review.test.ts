import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT } from "../args.ts";
import { run } from "../cli.ts";
import type { Secrets } from "../ctx.ts";
import type { Schema } from "../schema.ts";
import {
  fieldChanges,
  impactChanges,
  renderReview,
  reviewSchemas,
  verdictOf,
} from "../schema-review.ts";

const mem = (): Secrets => ({
  kind: "memory",
  get: () => undefined,
  set: () => {},
  delete: () => {},
});
const io = () => {
  const o: string[] = [];
  const e: string[] = [];
  return { o, e, io: { out: (s: string) => void o.push(s), err: (s: string) => void e.push(s) } };
};
const purchase = (props: Record<string, Schema>, version = "1.0.0"): Schema => ({
  type: "object",
  title: "purchase",
  "x-version": version,
  properties: props,
  required: ["id"],
});
const BASE = purchase({ id: { type: "string" }, currency: { type: "string" } });
const HEAD = purchase({ id: { type: "string" } });

function fixture(base: Schema[], head: Schema[], src = "") {
  const dir = mkdtempSync(join(tmpdir(), "bv-review-"));
  for (const [name, list] of [
    ["base", base],
    ["head", head],
  ] as const) {
    mkdirSync(join(dir, name));
    for (const s of list)
      writeFileSync(join(dir, name, `${s.title}.schema.json`), JSON.stringify(s, null, 2));
  }
  mkdirSync(join(dir, "src"));
  writeFileSync(join(dir, "src", "checkout.ts"), src);
  return dir;
}

describe("schema review: the pure parts (DX-106)", () => {
  it("lists removed, retyped and added fields with dot paths", () => {
    const a = {
      type: "object" as const,
      properties: {
        a: { type: "string" as const },
        o: { type: "object" as const, properties: { x: { type: "string" as const } } },
      },
    };
    const b = {
      type: "object" as const,
      properties: {
        a: { type: "integer" as const },
        o: { type: "object" as const, properties: { y: { type: "string" as const } } },
      },
    };
    expect(fieldChanges(a, b)).toEqual([
      { field: "a", change: "type_changed" },
      { field: "o.x", change: "removed" },
      { field: "o.y", change: "added" },
    ]);
  });
  it("a removed field is breaking until the major version is bumped", () => {
    const [r] = reviewSchemas([BASE], [HEAD]);
    expect(r).toMatchObject({ event: "purchase", level: "major", ok: false, needs: "2.0.0" });
    expect(verdictOf([r as never])).toBe("breaking");
    const [bumped] = reviewSchemas([BASE], [purchase(HEAD.properties ?? {}, "2.0.0")]);
    expect(bumped?.ok).toBe(true);
    expect(verdictOf(bumped ? [bumped] : [])).toBe("major");
  });
  it("a new event or an added optional field is minor; no change is none", () => {
    const added = purchase(
      { id: { type: "string" }, currency: { type: "string" }, note: { type: "string" } },
      "1.1.0",
    );
    expect(verdictOf(reviewSchemas([BASE], [added]))).toBe("minor");
    expect(verdictOf(reviewSchemas([], [BASE]))).toBe("minor");
    expect(reviewSchemas([BASE], [BASE])).toEqual([]);
  });
  it("a removed schema fails", () => {
    const rs = reviewSchemas([BASE], []);
    expect(rs[0]).toMatchObject({ status: "removed", ok: false });
    expect(impactChanges(rs)).toEqual([{ event: "purchase", change: "removed" }]);
  });
  it("asks the impact route about removed and retyped fields only", () => {
    const rs = reviewSchemas(
      [BASE],
      [purchase({ id: { type: "integer" }, note: { type: "string" } })],
    );
    expect(impactChanges(rs)).toEqual([
      { event: "purchase", field: "id", change: "type_changed" },
      { event: "purchase", field: "currency", change: "removed" },
    ]);
  });
  it("says so when nothing changed", () => {
    expect(renderReview({ reviews: [], dashboard: "https://p.test" })).toBe(
      "<!-- bivrotha-schema-review -->\n### Tracking plan review: none\n\nNo event schema changed.\n",
    );
  });
});

describe("bivrotha schema review", () => {
  const impact = {
    items: [
      {
        event: "purchase",
        field: "currency",
        change: "removed",
        references: {
          audiences: [{ id: "a1", name: "EUR buyers", path: "root.predicate.where.0" }],
          journeys: [],
        },
      },
    ],
  };
  const fetchOf = (calls: { url: string; body?: unknown; auth?: string }[]) =>
    (async (url: string, init?: { body?: string; headers?: Record<string, string> }) => {
      calls.push({
        url,
        ...(init?.body ? { body: JSON.parse(init.body) } : {}),
        ...(init?.headers?.authorization ? { auth: init.headers.authorization } : {}),
      });
      const text = JSON.stringify(impact);
      return {
        ok: true,
        status: 200,
        headers: { get: () => "application/json" },
        text: async () => text,
      };
    }) as unknown as typeof fetch;

  it("prints the one comment: verdict, field, call site, dependent, failing rule; exit 1", async () => {
    const dir = fixture(
      [BASE],
      [HEAD],
      'import { track } from "x";\n\ntrack("purchase", { id: "1" });\n',
    );
    const calls: { url: string; body?: unknown; auth?: string }[] = [];
    const out = io();
    const code = await run(
      [
        "schema",
        "review",
        join(dir, "base"),
        join(dir, "head"),
        "--src",
        join(dir, "src"),
        "--org",
        "o1",
        "--api",
        "https://p.test",
        "--token",
        "bvpat_t",
      ],
      out.io,
      {
        env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
        secrets: mem(),
        tty: false,
        fetch: fetchOf(calls),
      },
    );
    expect(code).toBe(EXIT.ERROR);
    expect(out.o.join("")).toBe(`<!-- bivrotha-schema-review -->
### Tracking plan review: breaking

1 event changed, 1 breaking without the version bump it needs.

| Event | Version | Verdict | Fields |
|---|---|---|---|
| \`purchase\` | 1.0.0 -> 1.0.0 | breaking | removed \`currency\` |

<details><summary>Call sites of \`purchase\` (1)</summary>

- \`${join(dir, "src", "checkout.ts")}:3\`

</details>

<details><summary>Dependents of \`purchase.currency\` (1)</summary>

- audience [EUR buyers](https://p.test/audiences) at \`root.predicate.where.0\`

</details>

---
Failing rule: \`purchase\` has a major change ($ property "currency" removed) and needs a version of 2.0.0 or higher in \`x-version\`, but the head declares 1.0.0.
`);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toContain("/api/v1/schemas/impact?");
    expect(calls[0]?.url).toContain("orgId=o1");
    expect(calls[0]?.auth).toBe("Bearer bvpat_t");
    expect(calls[0]?.body).toEqual({
      changes: [{ event: "purchase", field: "currency", change: "removed" }],
    });
  });

  it("passes with a major bump, and still lists the dependents", async () => {
    const dir = fixture([BASE], [purchase(HEAD.properties ?? {}, "2.0.0")]);
    const out = io();
    const code = await run(
      [
        "schema",
        "review",
        join(dir, "base"),
        join(dir, "head"),
        "--org",
        "o1",
        "--token",
        "bvpat_t",
        "--api",
        "https://p.test",
      ],
      out.io,
      {
        env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
        secrets: mem(),
        tty: false,
        fetch: fetchOf([]),
      },
    );
    expect(code).toBe(EXIT.OK);
    const md = out.o.join("");
    expect(md).toContain("### Tracking plan review: major");
    expect(md).toContain("Dependents of `purchase.currency`");
    expect(md).not.toContain("Failing rule");
  });

  it("works without a token (no dependents) and as JSON", async () => {
    const dir = fixture([BASE], [HEAD]);
    const calls: { url: string }[] = [];
    const out = io();
    const code = await run(
      ["schema", "review", join(dir, "base"), join(dir, "head"), "--format", "json"],
      out.io,
      {
        env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
        secrets: mem(),
        tty: false,
        fetch: fetchOf(calls),
      },
    );
    expect(code).toBe(EXIT.ERROR);
    expect(calls).toEqual([]);
    const j = JSON.parse(out.o.join(""));
    expect(j.verdict).toBe("breaking");
    expect(j.impact).toBeNull();
    expect(j.reviews[0].fields).toEqual([{ field: "currency", change: "removed" }]);
  });

  it("keeps the review when the impact call fails", async () => {
    const dir = fixture([BASE], [HEAD]);
    const out = io();
    const f = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    const code = await run(
      [
        "schema",
        "review",
        join(dir, "base"),
        join(dir, "head"),
        "--org",
        "o1",
        "--token",
        "bvpat_t",
      ],
      out.io,
      {
        env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
        secrets: mem(),
        tty: false,
        fetch: f,
      },
    );
    expect(code).toBe(EXIT.ERROR);
    expect(out.o.join("")).toContain("Dependents could not be checked");
  });

  it("treats a missing base directory as no schemas", async () => {
    const dir = fixture([], [BASE]);
    const out = io();
    const code = await run(["schema", "review", join(dir, "nope"), join(dir, "head")], out.io, {
      env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
      secrets: mem(),
      tty: false,
    });
    expect(code).toBe(EXIT.OK);
    expect(out.o.join("")).toContain("new event");
  });
});
