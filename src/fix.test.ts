import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { requestWriteApproval } from "./apply/client.ts";
import { parseArgs } from "./args.ts";
import { COMMAND_LIST } from "./commands/index.generated.ts";
import { errorText } from "./http.ts";
import { nextStep } from "./output.ts";
import { findResource } from "./resources.ts";

// DX-91: the next step an error names.
describe("nextStep and errorText", () => {
  const body = (fix: unknown) => ({ error: "x", fix });
  it("prefers the command, then the call, then the page", () => {
    expect(nextStep(body({ cli: "bivrotha apply a.yaml", docs: "https://d" }))).toBe(
      "next: bivrotha apply a.yaml",
    );
    expect(
      nextStep(
        body({
          api: {
            method: "PUT",
            path: "/api/v1/flags/k",
            headers: { "x-confirm-environment": "prod" },
          },
          docs: "https://d",
        }),
      ),
    ).toBe('next: PUT /api/v1/flags/k with headers {"x-confirm-environment":"prod"}');
    expect(nextStep(body({ docs: "https://d" }))).toBe("next: see https://d");
    expect(nextStep({ error: "x" })).toBeUndefined();
    expect(nextStep(body("nope"))).toBeUndefined();
    expect(nextStep(null)).toBeUndefined();
  });

  it("prints it under the error, and prints nothing extra without a fix", () => {
    const text = JSON.stringify({
      error: "managed_by_code",
      message: "m",
      fix: { cli: "bivrotha apply bivrotha.yaml", docs: "https://d" },
    });
    expect(errorText(409, text)).toMatch(/\nnext: bivrotha apply bivrotha\.yaml$/);
    expect(errorText(409, JSON.stringify({ error: "conflict" }))).not.toContain("next:");
  });
});

describe("approval request --kind --name", () => {
  it("asks for one resource with the digest the dashboard uses", async () => {
    const sent: { url: string; body: Record<string, unknown> }[] = [];
    const api = {
      base: "https://api.test",
      org: "o1",
      http: async (url: string, init?: { body?: string }) => {
        sent.push({ url, body: JSON.parse(init?.body ?? "{}") });
        return { ok: true, status: 201, json: async () => ({ id: "a1", status: "pending" }) };
      },
    };
    const a = await requestWriteApproval(api, "properties", "web", "why");
    expect(a).toEqual({ id: "a1", status: "pending" });
    const summary = [{ op: "update", kind: "properties", name: "web", fields: [] }];
    expect(sent[0]?.url).toContain("/api/v1/config/approvals");
    expect(sent[0]?.body).toEqual({
      planDigest: createHash("sha256").update(JSON.stringify(summary)).digest("hex"),
      summary,
      comment: "why",
    });
  });
});

// Every `bivrotha ...` command a registry puts in a fix parses and names a command this CLI has: the
// management registry (FIXES in app/src/server/http/problem.ts) and the edge's (fixFor in
// network/internal/edge/errors.go).
describe("every fix.cli names a known command", () => {
  const read = (p: string) => readFileSync(new URL(`../../../${p}`, import.meta.url), "utf8");
  // The two registries are the monorepo's files: the public mirror carries the CLI alone.
  const inMonorepo = existsSync(
    new URL("../../../app/src/server/http/problem.ts", import.meta.url),
  );
  const sources = inMonorepo
    ? [read("app/src/server/http/problem.ts"), read("network/internal/edge/errors.go")].join("\n")
    : "";
  const found = [
    ...sources.matchAll(/(?:cli:|CLI:)\s*[`"]([^`"\n]*bivrotha [^`"\n]+)[`"]/g),
    ...sources.matchAll(/CLI: +`(bivrotha [^`\n]+)`/g),
    ...sources.matchAll(/CLI: +"(bivrotha [^"\n]+)"/g),
  ].map((m) => m[1] ?? "");
  const known = (word: string) =>
    COMMAND_LIST.some((c) => c.names.includes(word)) || findResource(word) !== undefined;

  it.skipIf(!inMonorepo)("finds the commands", () => {
    expect(found.length).toBeGreaterThanOrEqual(4);
  });

  for (const cmd of new Set(found))
    it(cmd, () => {
      // placeholders: ${x} and <x> stand for a value, {id} for an id
      const line = cmd
        .replace(/\$\{[^}]*\}/g, "x")
        .replace(/<[^>]*>/g, "x")
        .replace(/\{[^}]*\}/g, "x");
      const words = line.match(/'[^']*'|\S+/g) ?? [];
      expect(words[0]).toBe("bivrotha");
      const a = parseArgs(words.slice(1).map((w) => w.replace(/^'|'$/g, "")));
      expect(known(a.pos[0] ?? ""), `unknown command: ${cmd}`).toBe(true);
    });
});
