import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import whole from "../../conformance.json" with { type: "json" };
import { EXIT } from "./args.ts";
import { run } from "./cli.ts";
import type { Secrets } from "./ctx.ts";

type Ex = { request: Record<string, unknown>; status: number; response: unknown };
type Case = {
  name: string;
  call: Record<string, unknown> & { op: string };
  exchanges: Ex[];
  result?: unknown;
  error?: { status: number; code: string; requiredPlan?: string; feature?: string };
};

const secrets: Secrets = { kind: "memory", get: () => undefined, set: () => {}, delete: () => {} };
const qs = (u: URL) => {
  const q: Record<string, string> = {};
  u.searchParams.forEach((v, k) => {
    q[k] = v;
  });
  return q;
};
const flag = (k: string, v: unknown) => (v === undefined ? [] : [`--${k}`, String(v)]);

/** Conformance op -> CLI argv; `items` marks --all output (NDJSON items). */
function argv(c: Case["call"]): { args: string[]; ndjson?: boolean } {
  const a = c as Record<string, unknown>;
  switch (c.op) {
    case "aspects.list":
      return {
        args: [
          "aspects",
          "list",
          ...["search", "domain", "sensitivity", "origin", "limit", "cursor"].flatMap((k) =>
            flag(k, a[k]),
          ),
        ],
      };
    case "aspects.all":
      return { args: ["aspects", "list", "--all", ...flag("domain", a.domain)], ndjson: true };
    case "aspects.search":
      return { args: ["aspects", "search", String(a.q), ...flag("limit", a.limit)] };
    case "aspects.changes":
    case "aspects.allChanges":
      return {
        args: [
          "aspects",
          "changes",
          ...(c.op === "aspects.allChanges" ? ["--all"] : []),
          ...["since", "change", "limit", "cursor"].flatMap((k) => flag(k, a[k])),
          ...(a.affected ? ["--affected"] : []),
        ],
        ...(c.op === "aspects.allChanges" ? { ndjson: true } : {}),
      };
    case "aspects.get":
      return { args: ["aspects", "show", String(a.key), ...flag("depth", a.depth)] };
    case "aspects.custom.put":
      return {
        args: ["aspects", "custom", "set", String(a.key), "--data", JSON.stringify(a.aspect)],
      };
    case "aspects.question":
      return {
        args: ["aspects", "question", ...(a.keys as string[]), ...flag("locale", a.locale)],
      };
    case "aspects.proposals.create":
      return { args: ["aspects", "propose", "--data", JSON.stringify(a.proposal)] };
    case "aspects.setOverride": {
      const o = a.override as { label?: string; disabled?: boolean };
      return {
        args: [
          "aspects",
          "override",
          "set",
          String(a.key),
          ...flag("label", o.label),
          ...(o.disabled ? ["--disabled"] : []),
        ],
      };
    }
    case "taxonomy.propose": {
      const file = join(mkdtempSync(join(tmpdir(), "bv-tax-")), "nodes.json");
      writeFileSync(file, JSON.stringify(a.nodes));
      return { args: ["taxonomy", "propose", "--file", file] };
    }
    case "taxonomy.proposals":
      return {
        args: ["taxonomy", "proposals", ...flag("state", a.state), ...flag("limit", a.limit)],
      };
    case "mappings.suggestions":
      return {
        args: [
          "mappings",
          "suggest",
          ...flag("event", a.event),
          ...flag("source-path", a.sourcePath),
        ],
      };
    case "taxonomy.proposal":
      return { args: ["taxonomy", "proposals", String(a.id)] };
    case "aspects.clearOverride":
      return { args: ["aspects", "override", "clear", String(a.key)] };
    case "paginate": {
      const q = a.query as Record<string, string>;
      return {
        args: [
          String(a.path).replace(/^\//, ""),
          "list",
          "--all",
          ...Object.entries(q).flatMap(([k, v]) => flag(k, v)),
        ],
        ndjson: true,
      };
    }
    case "billing":
      return { args: ["billing", "get"] };
    case "vocabulary.install":
      return {
        args: [
          "schemas",
          "vocabulary",
          "install",
          ...(a.version ? [String(a.version)] : []),
          ...(a.merge ? ["--merge"] : []),
        ],
      };
    case "identity.contacts.list":
      return { args: ["identity", "contacts", String(a.subject)] };
    case "identity.contacts.remove":
      return { args: ["identity", "contacts", "remove", String(a.subject), String(a.id)] };
    case "readiness.get":
      return { args: ["readiness", "--property", String(a.id)] };
    case "audit.list":
      return {
        args: [
          "audit",
          "list",
          ...flag("log", a.log),
          ...flag("actor-type", a.actorType),
          ...flag("subject", a.subject),
        ],
      };
    case "audit.actions":
      return { args: ["audit", "actions", ...flag("log", a.log)] };
    case "webhooks.replay":
      return {
        args: [
          "webhooks",
          "replay",
          String(a.id),
          ...flag("after-seq", a.afterSeq),
          ...flag("limit", a.limit),
        ],
      };
    case "operatorAccess.list":
      return { args: ["operator-access", "list", ...flag("status", a.status)] };
    case "operatorAccess.approve":
    case "operatorAccess.deny":
    case "operatorAccess.revoke":
      return { args: ["operator-access", c.op.split(".")[1] ?? "", String(a.id)] };
    case "tombstone.get":
      return { args: ["consent", "tombstone", "get", String(a.subject)] };
    case "tombstone.lift":
      return {
        args: ["consent", "tombstone", "lift", String(a.subject), ...flag("reason", a.reason)],
      };
    case "preferences.setBatch": {
      const file = join(mkdtempSync(join(tmpdir(), "bv-prefs-")), "rows.ndjson");
      writeFileSync(file, (a.rows as unknown[]).map((r) => JSON.stringify(r)).join("\n"));
      return { args: ["preferences", "import", file] };
    }
    case "profile.stateRules.get":
      return { args: ["profile", "state-rules", "get", ...flag("property", c.property)] };
    case "profile.stateRules.set":
      return {
        args: [
          "profile",
          "state-rules",
          "set",
          "--data",
          JSON.stringify({ lifecycle: c.lifecycle, intent: c.intent }),
          ...flag("property", c.property),
        ],
      };
    case "profile.stateRules.clear":
      return { args: ["profile", "state-rules", "clear", ...flag("property", c.property)] };
    case "properties.reset":
      return {
        args: [
          "properties",
          "reset",
          String(a.id),
          "--data",
          JSON.stringify({ confirm: a.confirm }),
        ],
      };
    case "properties.seed":
      return {
        args: [
          "properties",
          "seed",
          String(a.id),
          "--data",
          JSON.stringify({ profiles: a.profiles, days: a.days }),
        ],
      };
    case "properties.seedStatus":
      return { args: ["properties", "job", String(a.id), "seed"] };
    case "properties.delete":
      return { args: ["properties", "delete", String(a.id)] };
    case "properties.purge":
      return { args: ["properties", "delete", String(a.id), "--purge"] };
    case "properties.restore":
      return { args: ["properties", "restore", String(a.id)] };
    case "integration.verify":
      return {
        args: [
          "integrations",
          "verify",
          String(a.id),
          ...flag("org", a.orgId),
          ...flag("source", a.sourceKey),
        ],
      };
  }
  throw new Error(`unmapped op ${c.op}`);
}

/** The CLI prints its own summary of an import, not the response of the call. */
function importSummary(r: {
  results: { changed: number; skipped: unknown[] }[];
  written: number;
  failed: number;
}) {
  return {
    rows: r.results.length,
    written: r.written,
    failed: r.failed,
    changed: r.results.reduce((n, x) => n + x.changed, 0),
    skipped: r.results.reduce((n, x) => n + x.skipped.length, 0),
  };
}

describe("shared conformance suite: management (CLI)", () => {
  for (const c of (whole as unknown as { management: { cases: Case[] } }).management.cases) {
    it(c.name, async () => {
      const seen: unknown[] = [];
      const queue = [...c.exchanges];
      const f = (async (u: string, init?: { method?: string; body?: string }) => {
        const url = new URL(u);
        const ex = queue.shift();
        seen.push({
          method: init?.method,
          path: url.pathname,
          query: qs(url),
          ...(init?.body ? { body: JSON.parse(init.body) } : {}),
        });
        const status = ex?.status ?? 500;
        const text = ex?.response == null ? "" : JSON.stringify(ex.response);
        return {
          ok: status < 300,
          status,
          headers: { get: (k: string) => (k === "content-type" ? "application/json" : null) },
          text: async () => text,
        };
      }) as unknown as typeof fetch;
      const { args, ndjson } = argv(c.call);
      const out: string[] = [];
      const err: string[] = [];
      const code = await run(
        [...args, "--json", "--token", "t", "--api", "https://app"],
        { out: (s) => void out.push(s), err: (s) => void err.push(s) },
        {
          env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
          secrets,
          tty: false,
          fetch: f,
        },
      );
      expect(seen).toEqual(c.exchanges.map((x) => ({ query: {}, ...x.request })));
      if (c.error) {
        expect(code).not.toBe(EXIT.OK);
        const msg = err.join("");
        expect(msg).toContain(`HTTP ${c.error.status} ${c.error.code}`);
        for (const v of [c.error.requiredPlan, c.error.feature]) if (v) expect(msg).toContain(v);
        return;
      }
      const isImport = c.call.op === "preferences.setBatch";
      const failed = isImport && (c.result as { failed: number }).failed > 0;
      expect(code).toBe(failed ? EXIT.ERROR : EXIT.OK); // an import with a failed row exits 1
      const text = out.join("").trim();
      const got = ndjson
        ? text
            .split("\n")
            .filter(Boolean)
            .map((l) => JSON.parse(l))
        : text
          ? JSON.parse(text)
          : null;
      const want = isImport
        ? importSummary(c.result as Parameters<typeof importSummary>[0])
        : c.result;
      expect(isImport ? { ...got, failedFile: undefined } : got).toEqual(want ?? null);
    });
  }
});
