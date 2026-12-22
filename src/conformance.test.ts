import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import whole from "../testdata/conformance.json" with { type: "json" };
import { EXIT } from "./args.ts";
import { run } from "./cli.ts";
import type { Secrets } from "./ctx.ts";

// `then` is the second event of a sequence leaf; a computed key keeps it from reading as a thenable
const THEN = "then";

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

const enc = (v: unknown) => encodeURIComponent(String(v));
/** The call's fields without `op` and the named ones: the body of a passthrough request. */
const rest = (a: Record<string, unknown>, ...omit: string[]) =>
  Object.fromEntries(Object.entries(a).filter(([k]) => k !== "op" && !omit.includes(k)));
const pick = (a: Record<string, unknown>, ...keys: string[]) =>
  Object.fromEntries(keys.filter((k) => a[k] !== undefined).map((k) => [k, a[k]]));
/** `bivrotha api METHOD /path?query --data body`: undefined query values are left out. */
function call(
  method: string,
  path: string,
  query: Record<string, unknown> = {},
  body?: unknown,
): { args: string[] } {
  const q = new URLSearchParams(
    Object.fromEntries(
      Object.entries(query)
        .filter(([, v]) => v !== undefined)
        .map(([k, v]) => [k, String(v)]),
    ),
  ).toString();
  return {
    args: [
      "api",
      method,
      q ? `${path}?${q}` : path,
      ...(body ? ["--data", JSON.stringify(body)] : []),
    ],
  };
}

/** Conformance op -> CLI argv; `items` marks --all output (NDJSON items). */
function argv(c: Case["call"]): { args: string[]; ndjson?: boolean; then?: string[] } {
  const a = c as Record<string, unknown>;
  switch (c.op) {
    case "aspects.list":
      return {
        args: [
          "aspects",
          "list",
          ...["search", "domain", "sensitivity", "origin", "type", "limit", "cursor"].flatMap((k) =>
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
      // the CLI refuses a depth above 2 before sending; the case is about the server's answer
      if (Number(a.depth) > 2) return call("GET", `/aspects/${a.key}`, pick(a, "depth"));
      return {
        args: [
          "aspects",
          "show",
          String(a.key),
          ...flag("depth", a.depth),
          ...flag("types", a.types),
          ...flag("min-weight", a.minWeight),
        ],
      };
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
      const o = a.override as {
        label?: string;
        disabled?: boolean;
        halfLifeDays?: number;
        extraValues?: string[];
        valueAliases?: Record<string, string>;
        inferable?: boolean;
      };
      return {
        args: [
          "aspects",
          "override",
          "set",
          String(a.key),
          ...flag("label", o.label),
          ...(o.disabled ? ["--disabled"] : []),
          ...flag("half-life-days", o.halfLifeDays),
          ...flag("extra-values", o.extraValues?.join(",")),
          ...Object.entries(o.valueAliases ?? {}).flatMap(([k, v]) =>
            flag("value-alias", `${k}=${v}`),
          ),
          ...flag("inferable", o.inferable),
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
          ...flag("pack", a.pack),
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
    // ops with no command of their own go through `bivrotha api`, the CLI's generic call
    case "dsr.exportLink":
      return call("POST", `/dsr/${a.id}/export`, {}, pick(a, "orgId", "format", "ttlSeconds"));
    case "dsr.bulk":
      return call("POST", "/dsr/bulk", {}, pick(a, "orgId", "kind", "subjects"));
    case "dsr.bulkStatus":
      return call("GET", `/dsr/bulk/${a.jobId}`, pick(a, "cursor", "limit"));
    case "dsr.create":
      return call(
        "POST",
        "/dsr",
        {},
        pick(a, "orgId", "kind", "subject", "jurisdiction", "rectify"),
      );
    case "dsr.jurisdictions":
      return call("GET", "/dsr/jurisdictions", pick(a, "orgId"));
    case "dsr.decide":
      return call("POST", `/dsr/${a.id}/decision`, {}, pick(a, "orgId", "decision", "reasonCode"));
    case "dsr.extend":
      return call("PATCH", `/dsr/${a.id}`, {}, pick(a, "orgId", "extendedTo", "extensionReason"));
    case "sensitiveTerms.get":
      return call("GET", "/consent/sensitive-terms", pick(a, "version"));
    case "schemaSettings.put":
      return call("PUT", "/schemas/settings", {}, pick(a, "eventName", "subjectMatter"));
    case "limits.get":
      return call("GET", "/limits", pick(a, "orgId"));
    case "limits.requestIncrease":
      return call(
        "POST",
        "/limits/increase-requests",
        {},
        pick(a, "scope", "requested", "reason", "orgId"),
      );
    case "limits.increaseRequests":
      return call("GET", "/limits/increase-requests", pick(a, "orgId"));
    case "properties.create":
      return call(
        "POST",
        "/properties",
        {},
        pick(a, "environment", "orgId", "sharingMode", "nicheNode"),
      );
    case "connectors.backfill":
      return call("POST", `/connectors/${a.connector}/${enc(a.sourceKey)}/backfill`, {}, a.body);
    case "connectors.backfillStatus":
      return call(
        "GET",
        `/connectors/${a.connector}/${enc(a.sourceKey)}/backfill`,
        pick(a, "jobId"),
      );
    case "profileChangeSettings.get":
      return call("GET", "/profiles/change-settings");
    case "profileChangeSettings.set":
      return call("PUT", "/profiles/change-settings", {}, pick(a, "scoreDelta"));
    case "support.report":
      return call(
        "POST",
        "/support/tickets",
        {},
        pick(a, "subject", "description", "severity", "requestIds"),
      );
    case "support.get":
      return call("GET", `/support/tickets/${a.id}`);
    case "billing.sla":
      return call("GET", "/billing/sla", pick(a, "period"));
    case "billing.claimSla":
      return call("POST", "/billing/sla/claims", {}, pick(a, "period"));
    case "status.probes":
      return call("GET", "/status/probes", pick(a, "component", "bucket"));
    case "interests.aliases.set":
      return call("PUT", "/interests/aliases", {}, pick(a, "kind", "from", "to"));
    case "interests.aliases.list":
      return call("GET", "/interests/aliases", pick(a, "kind", "search", "limit"));
    case "interests.aliases.remove":
      return call("DELETE", "/interests/aliases", pick(a, "kind", "from"));
    case "interests.aliases.apply":
      return call("POST", "/interests/aliases/apply");
    case "interests.aliases.applyState":
      return call("GET", `/interests/aliases/apply/${a.jobId}`);
    case "interests.normalize":
      return call("POST", "/interests/normalize", {}, pick(a, "kind", "values"));
    case "aspects.types":
      return { args: ["aspects", "types"] };
    case "profiles.at":
      return call("GET", "/profiles", {
        subject: a.subject,
        at: new Date(String(a.at)).toISOString(),
        include: (a.include as string[] | undefined)?.join(","),
        keys: (a.keys as string[] | undefined)?.join(","),
      });
    case "profiles.lookupAt":
      return call(
        "POST",
        "/profiles/lookup",
        {},
        { subjects: a.subjects, at: new Date(String(a.at)).toISOString() },
      );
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
      // the command also adds `org` to the query (both org conventions, C5), which the shared case does not
      return call("POST", `/integrations/${enc(a.id)}/verify`, {}, rest(a, "id"));
    case "rights.getPolicy":
      return call("GET", "/consent/rights-policy", pick(a, "orgId"));
    case "rights.putPolicy":
      return call("PUT", "/consent/rights-policy", {}, rest(a));
    case "rights.decide":
      return call("POST", `/rights/${enc(a.id)}/decision`, {}, rest(a, "id"));
    case "aspects.sizeConversions":
      return call("GET", "/aspects/size-conversions", pick(a, "domain", "scale"));
    case "aspects.setDomain":
      return call("PUT", `/aspects/domains/${enc(a.domain)}/override`, {}, rest(a, "domain"));
    case "aspects.clearDomain":
      return call("DELETE", `/aspects/domains/${enc(a.domain)}/override`);
    case "aspects.collisions":
      return call("GET", "/aspects/collisions");
    case "connectors.test":
      return call("POST", `/connectors/${enc(a.connector)}/${enc(a.sourceKey)}/test`, {}, a.body);
    case "connectors.stats":
      return call(
        "GET",
        `/connectors/${enc(a.connector)}/${enc(a.sourceKey)}/stats`,
        pick(a, "days"),
      );
    case "eventSensitiveTerms.get":
      return call("GET", "/events/sensitive-terms", pick(a, "version"));
    case "sensitivity.checkBatch":
      return call("POST", "/events/sensitivity-check", {}, rest(a));
    case "catalogSensitivity.get":
      return call("GET", "/catalogs/sensitivity", pick(a, "catalog"));
    case "catalogs.complements.get":
      return call("GET", "/catalogs/complements", pick(a, "catalog", "category"));
    case "catalogs.complements.put":
      return call("PUT", "/catalogs/complements", {}, pick(a, "catalog", "map", "mode"));
    case "catalogs.complements.delete":
      return call("DELETE", "/catalogs/complements", pick(a, "catalog", "category"));
    case "requests.list":
      return call(
        "GET",
        "/requests",
        pick(a, "orgId", "source", "keyId", "statusCode", "minDurationMs", "limit"),
      );
    case "requests.stats":
      return call("GET", "/requests/stats", {
        ...pick(a, "orgId", "bucket"),
        groupBy: (a.groupBy as string[] | undefined)?.join(","),
      });
    case "logDrains.create":
      return call("POST", "/log-drains", pick(a, "orgId"), rest(a, "orgId"));
    case "logDrains.update":
      return call("PATCH", `/log-drains/${enc(a.id)}`, pick(a, "orgId"), rest(a, "orgId", "id"));
    case "logDrains.test":
      return call("POST", `/log-drains/${enc(a.id)}/test`, pick(a, "orgId"));
    case "members.remove":
      return call("DELETE", `/users/${enc(a.userId)}`, pick(a, "orgId"));
    case "members.tokens": {
      const first = call("GET", `/users/${enc(a.userId)}/tokens`, pick(a, "orgId"));
      // the case lists the tokens, then ends one: two invocations, the last one's output is the result
      return {
        ...first,
        [THEN]: call("DELETE", `/users/${enc(a.userId)}/tokens/${enc(a.revoke)}`, pick(a, "orgId"))
          .args,
      };
    }
    case "profiles.export":
      return {
        args: [
          "profile",
          "export",
          ...flag("updated-after", a.updatedAfter),
          ...flag("audience", a.audience),
          ...flag("include", (a.include as string[] | undefined)?.join(",")),
          ...flag("source", a.source),
        ],
        ndjson: true,
      };
    case "regionMoves.plan":
      return call(
        "POST",
        "/region-moves",
        {},
        { ...pick(a, "propertyId", "to", "orgId"), dryRun: true },
      );
    case "regionMoves.cancel":
      return call("POST", `/region-moves/${enc(a.id)}/cancel`, pick(a, "orgId"), {});
    case "sandbox.seed":
      return call("POST", "/sandbox/seed", pick(a, "orgId"), rest(a, "orgId"));
    case "sandbox.clear":
      return call("DELETE", "/sandbox/seed", pick(a, "orgId", "propertyId"));
    case "legal.networkAgreement":
      return call("GET", "/legal/network-agreement");
    case "legal.signNetworkAgreement":
      return call("POST", "/legal/network-agreement", {}, pick(a, "version"));
    case "network.report":
      return call("POST", "/network/reports", {}, rest(a));
    case "network.reports":
      return call("GET", "/network/reports");
    case "audiences.update":
      return call("PUT", `/audiences/${enc(a.id)}`, {}, a.body);
    case "market.activate":
      return call("POST", `/licenses/${enc(a.licenseId)}/activate`, {}, pick(a, "destinationId"));
    case "market.exportLicense":
      return call("POST", `/licenses/${enc(a.licenseId)}/exports`, {}, pick(a, "exportId"));
    case "market.insight":
      return call("GET", `/licenses/${enc(a.licenseId)}/insight`);
    case "market.deliveries":
      return call("GET", `/licenses/${enc(a.licenseId)}/deliveries`);
    case "market.listingLicenses":
      return call("GET", `/listings/${enc(a.listingId)}/licenses`);
    case "market.ledger":
      return call("GET", "/market/ledger", pick(a, "period"));
    case "market.statements":
      return call("GET", "/market/statements");
    case "billing.profile":
      return call("GET", "/billing/profile");
    case "billing.setProfile":
      return call("PUT", "/billing/profile", {}, rest(a));
    case "billing.portal":
      return call("GET", "/billing/portal");
    case "billing.changePlan":
      return call("POST", "/billing", {}, rest(a));
    case "billing.estimate":
      return call("POST", "/billing/estimate", {}, rest(a));
    case "billing.usageExport":
      return call("GET", "/billing/usage-export", {
        ...pick(a, "period", "groupBy"),
        format: "json",
      });
    case "requests.deprecated":
      return call("GET", "/requests", { ...pick(a, "orgId", "since"), deprecated: "1" });
    case "alertKinds.list":
      return call("GET", "/observability/alert-kinds");
    case "logDrains.replay":
      return call("POST", `/log-drains/${enc(a.id)}/replay`, pick(a, "orgId"), pick(a, "afterSeq"));
    case "properties.move":
      return call(
        "POST",
        `/properties/${enc(a.id)}/move`,
        pick(a, "orgId"),
        pick(a, "toOrgId", "history"),
      );
    case "moves.accept":
      return call("POST", `/properties/moves/${enc(a.moveId)}/accept`, pick(a, "orgId"));
    case "properties.regionMove":
      return call(
        "POST",
        `/properties/${enc(a.id)}/region-move`,
        pick(a, "orgId"),
        pick(a, "toRegion"),
      );
    case "orgs.regionMigrationReport":
      return call("GET", `/orgs/${enc(a.orgId)}/region-migration`, pick(a, "to"));
    case "orgs.get":
      return call(
        "GET",
        `/orgs/${enc(a.orgId)}`,
        a.adminEnvironment ? { orgId: a.orgId, environment: a.adminEnvironment } : {},
      );
    case "orgs.update":
      return call("PATCH", `/orgs/${enc(a.orgId)}`, {}, a.body);
    case "properties.promote":
      return call("POST", `/properties/${enc(a.id)}/promote`, pick(a, "orgId"), {
        ...pick(a, "to"),
        dryRun: true,
      });
    case "propertyGroups.create":
      return call("POST", "/property-groups", pick(a, "orgId"), rest(a, "orgId"));
    case "propertyGroups.update":
      return call(
        "PATCH",
        `/property-groups/${enc(a.id)}`,
        pick(a, "orgId"),
        rest(a, "orgId", "id"),
      );
    case "propertyGroups.properties":
      return call("GET", `/property-groups/${enc(a.id)}/properties`, pick(a, "orgId"));
    case "interests.settings.get":
      return call("GET", "/interests/settings");
    case "interests.settings.set":
      return call("PUT", "/interests/settings", {}, rest(a));
    case "aspects.usage":
      return call("GET", "/aspects/usage", pick(a, "event", "days"));
    case "aspects.scanUsage":
      return call("POST", "/aspects/usage/scan", {}, pick(a, "days"));
    case "aspects.suggest":
      return call("POST", "/aspects/suggest", {}, a.req);
    case "aspects.setMapping":
      return call("PUT", "/aspects/mappings", {}, a.mapping);
    case "aspects.coverage":
      return call("GET", "/aspects/coverage", pick(a, "domain", "held", "minProfiles"));
    case "aspects.refreshCoverage":
      return call("POST", "/aspects/coverage/refresh");
    case "computedTraits.update":
      return call("PUT", "/computed-traits", {}, rest(a));
    case "predictions.create":
      return call("POST", "/predictions", {}, a.model);
    case "recommend.bulk.create":
      return call("POST", "/recommend/bulk", {}, rest(a));
    case "recommend.bulk.get":
      return call("GET", `/recommend/bulk/${enc(a.id)}`);
    case "recommend.bulk.list":
      return call("GET", "/recommend/bulk", pick(a, "limit"));
    case "recommend.bulk.cancel":
      return call("DELETE", `/recommend/bulk/${enc(a.id)}`);
    case "recommend.bulk.download":
      return { args: ["recommend", "bulk", "download", String(a.id)] };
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
      const { args, ndjson, then } = argv(c.call);
      const out: string[] = [];
      const err: string[] = [];
      let code = 0;
      for (const [i, argvOfRun] of [args, ...(then ? [then] : [])].entries()) {
        if (i > 0) out.length = 0; // the last invocation's output is the case's result
        code = await run(
          [...argvOfRun, "--json", "--token", "t", "--api", "https://app"],
          { out: (s) => void out.push(s), err: (s) => void err.push(s) },
          {
            env: { BIVROTHA_CONFIG_DIR: "/tmp/__bv_cfg_none", CI: "1" },
            secrets,
            tty: false,
            fetch: f,
          },
        );
      }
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
