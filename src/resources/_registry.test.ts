import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  entries,
  ident,
  isEntry,
  orderOf,
  renderCommands,
  renderKinds,
  renderResources,
  renderSchema,
} from "../../scripts/gen-index.mjs";
import { base } from "../apply/kinds/_schema.ts";
import { KINDS } from "../apply/kinds.ts";
import { HELP, run } from "../cli.ts";
import { COMMAND_LIST } from "../commands/index.generated.ts";
import { RESOURCES } from "../resources.ts";

/** The lists before the one-file-per-entry split, in their order; later entries are added here. */
const RESOURCE_NAMES = [
  "orgs",
  "org-groups",
  "properties",
  "moves",
  "keys",
  "tokens",
  "sources",
  "schemas",
  "audiences",
  "flags",
  "journeys",
  "predictions",
  "destinations",
  "connectors",
  "transformations",
  "models",
  "warehouse-connections",
  "preference-definitions",
  "experiments",
  "audience-catalog",
  "catalogs",
  "catalog-items",
  "catalog-imports",
  "catalog-vectors",
  "catalog-owners",
  "catalog-changes",
  "recommendation-slots",
  "catalog-feeds",
  "catalog-category-map",
  "catalog-synonyms",
  "computed-traits",
  "computed-trait-sets",
  "warehouse-exports",
  "sdk-config",
  "event-policy",
  "schema-settings",
  "handoff",
  "rules",
  "invitations",
  "users",
  "consent-settings",
  "consent-keys",
  "consent-region-groups",
  "consent-notices",
  "retention",
  "store-retention",
  "consent-purposes",
  "consent-subject",
  "consent-subjects",
  "member-policy",
  "recommend-settings",
  "catalog-triggers",
  "explain-templates",
  "preference-centre",
  "billing",
  "aspects",
  "aspect-domains",
  "custom-aspects",
  "aspect-collisions",
  "aspect-mappings",
  "labels",
  "billing-identity",
  "group-token-policy",
  "invoices",
  "billing-profile",
  "billing-portal",
  "sla",
  "sla-claims",
  "status-probes",
  "model-preview",
  "profile-panel",
  "webhook-endpoints",
  "service-accounts",
  "teams",
  "roles",
  "hostnames",
  "alert-channels",
  "monitors",
  "reports",
  "dashboards",
  "shares",
  "analytics-jobs",
  "suggestions-report",
  "usage",
  "data-health",
  "identity-kinds",
  "security-policy",
  "security-policy-report",
  "audience-destinations",
  "milestones",
  "sso",
  "scim-tokens",
  "scim-group-mappings",
  "group-proposals",
  "destination-oauth",
  "drains",
  "destination-function-preview",
  "function-destinations",
  "operator-access",
  "collaborations",
  "property-groups",
  "profile-journeys",
  "region-moves",
  "journey-settings",
  "legal-processing-record",
  "consent-timeline",
  "listings",
  "licenses",
  "market-ledger",
  "market-statements",
  "integrations",
  "standing-queries",
  "scores",
  "sender-domains",
  "catalog-complements",
];
const KIND_NAMES = [
  "properties",
  "propertyOrigins",
  "propertyAppClients",
  "propertyWriteProof",
  "org",
  "sources",
  "destinations",
  "webhooks",
  "audiences",
  "vocabulary",
  "schemas",
  "transformations",
  "flags",
  "experiments",
  "journeys",
  "journeySettings",
  "analyticsSettings",
  "predictions",
  "connectors",
  "connectorInbound",
  "catalog",
  "recommendationSlots",
  "catalogFeeds",
  "catalogCategoryMap",
  "catalogSynonyms",
  "monitors",
  "alertChannels",
  "reports",
  "dashboards",
  "lookalike",
  "lookalikeSeeds",
  "identityRules",
  "identityPropertyRules",
  "lookalikeUrlMap",
  "memberPolicy",
  "rightsPolicy",
  "preferenceCentre",
  "warehouseConnections",
  "warehouseModels",
  "computedTraitSets",
  "computedTraits",
  "scores",
  "warehouseExports",
  "groupBenchmarks",
  "attributionTouchTypes",
  "attributionCodes",
  "attributionSettings",
  "campaignLinks",
  "consentGroups",
  "consent",
  "consentKeys",
  "consentCategoryMap",
  "consentScope",
  "retention",
  "storeRetention",
  "sdkConfig",
  "conversions",
  "eventPolicy",
  "schemaSettings",
  "recommend_settings",
  "profileStateRules",
  "catalog_triggers",
  "profileFixtures",
  "roles",
  "users",
  "serviceAccounts",
  "teams",
  "mappingValues",
  "preferenceDefinitions",
  "preferenceTopics",
  "handoff",
  "hostnames",
  "mappings",
  "keys",
  "identityKinds",
  "networkControls",
  "profilePanel",
  "customAspects",
  "aspectMappings",
  "aspectOverrides",
  "milestones",
  "explainTemplates",
  "profileChanges",
  "interestSettings",
  "eventUnits",
  "analyticsDimensions",
  "riskFlagKeys",
  "logDrains",
  "propertyGroups",
];
/** Every first word the hand-written dispatch switch handled. */
const COMMAND_WORDS = [
  // the words the commands added since answer (the test sorts both lists, so their place here is free)
  ...["agents", "annotations", "conversions", "debug", "dimensions", "embed-token", "embed-tokens"],
  ...["exports", "imports", "legal", "legal", "links", "meta", "migrate", "next-questions"],
  ...["pull-sources", "pulls", "sa", "suppression", "suppressions", "usage", "warehouse-export"],
  ...["warehouse-exports", "import", "events", "dev", "promote", "billing", "lookup", "analytics"],
  ...["analytics", "attribution", "attribution", "attribution", "catalog", "catalog", "catalog"],
  ...["catalog", "catalog", "catalogs", "catalogs", "catalogs", "catalogs", "catalogs"],
  ...["connector", "connectors", "identity", "identity", "identity", "identity", "integration"],
  ...["integration", "integrations", "integrations", "mapping", "mappings", "prediction"],
  ...["predictions", "profile", "profile", "profiles", "profiles", "profiles", "profiles"],
  ...["properties", "property", "schemas", "service-account", "service-accounts", "token"],
  ...["tokens", "network", "network", "network", "network"],
  ...Array(9).fill("audience"),
  ...Array(9).fill("audiences"),
  ...Array(7).fill("group"),
  ...Array(7).fill("groups"),
  "account-import",
  "account-imports",
  "alias",
  "account",
  "alerts",
  "alert",
  "analytics",
  "api",
  "properties",
  "property",
  "aspects",
  "aspect",
  "login",
  "logout",
  "whoami",
  "use",
  "env",
  "auth",
  "billing",
  "billing",
  "destinations",
  "destination",
  "dest",
  "connectors",
  "connector",
  "changelog",
  "completion",
  "export",
  "pull",
  "promote",
  "config",
  "conformance",
  "connectors",
  "connector",
  "connectors",
  "connector",
  "deprecations",
  "destinations",
  "destination",
  "dest",
  "destinations",
  "destination",
  "dest",
  "destinations",
  "destination",
  "dest",
  "destinations",
  "destination",
  "dest",
  "dev",
  "dev",
  "docs",
  "doctor",
  "dsr",
  "edge-limits",
  "events",
  "profile",
  "profiles",
  "feedback",
  "flags",
  "flag",
  "experiments",
  "generate",
  "group",
  "history",
  "revert",
  "identity",
  "identity",
  "identity",
  "import",
  "init",
  "integrations",
  "integration",
  "interests",
  "interest",
  "jobs",
  "key",
  "keys",
  "job",
  "limits",
  "lookalike",
  "lookalikes",
  "profile",
  "profiles",
  "lookup",
  "recommend",
  "group",
  "groups",
  "wearer",
  "wearers",
  "consent",
  "preferences",
  "prefs",
  "audience",
  "audiences",
  "query",
  "mappings",
  "mapping",
  "metrics",
  "network",
  "open",
  "where",
  "requests",
  "request",
  "audit",
  "properties",
  "property",
  "plan",
  "apply",
  "approval",
  "drift",
  "predictions",
  "prediction",
  "preferences",
  "prefs",
  "properties",
  "property",
  "readiness",
  "search",
  "restore",
  "trash",
  "rights",
  "rules",
  "sandbox",
  "schema-of",
  "schema",
  "sdks",
  "security",
  "service-accounts",
  "service-account",
  "quickstart",
  "audience",
  "audiences",
  "sources",
  "source",
  "status",
  "support",
  "taxonomy",
  "test-data",
  "tokens",
  "token",
  "traits",
  "version",
  "visitor-tokens",
  "visitor-token",
  "schemas",
  "warehouse",
  "webhooks",
  "webhook",
];

const sources = (dir: string) =>
  Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith(".ts"))
      .map((f) => [f, readFileSync(`${dir}/${f}`, "utf8")]),
  );
const cli = async (...argv: string[]) => {
  const said: string[] = [];
  const io = { out: (s: string) => void said.push(s), err: (s: string) => void said.push(s) };
  const code = await run(argv, io, { env: {}, dir: "/nonexistent", tty: false });
  return { code, text: said.join("") };
};

describe("generated registries (one file per resource, kind and command)", () => {
  it("lists the same resources, kinds and command words as before the split, in the same order", () => {
    expect(RESOURCES.map((r) => r.name)).toEqual(RESOURCE_NAMES);
    expect(KINDS).toEqual(KIND_NAMES);
    const words = COMMAND_LIST.flatMap((c) => c.names);
    expect([...words].sort()).toEqual([...COMMAND_WORDS].sort());
    // one unconditional command per word: a second file claiming a word would shadow the first
    // (commands with a `when` share a word and are picked by their arguments)
    const plain = COMMAND_LIST.filter((c) => !c.when).flatMap((c) => c.names);
    expect(new Set(plain).size).toBe(plain.length);
    expect(HELP).toContain(`\n  ${RESOURCE_NAMES.join(", ")}\n`);
    expect(HELP).toContain("requests get|list, audit list|tail|export");
    // a command that carries a summary (the commands added since the split) is listed in `--help`
    for (const c of COMMAND_LIST.filter((x) => x.summary))
      expect(HELP, c.names[0]).toContain(`  ${(c.names[0] ?? "").padEnd(14)} ${c.summary}`);
  });

  it("the checked-in indexes and config schema are what the generator writes", () => {
    const resources = entries(sources("src/resources"), "resource", true);
    const kinds = entries(sources("src/apply/kinds"), "kind", true);
    const commands = entries(sources("src/commands"), "command", false);
    expect(readFileSync("src/resources/index.generated.ts", "utf8")).toBe(
      renderResources(resources),
    );
    expect(readFileSync("src/apply/kinds/index.generated.ts", "utf8")).toBe(renderKinds(kinds));
    expect(readFileSync("src/commands/index.generated.ts", "utf8")).toBe(renderCommands(commands));
    const schema = JSON.parse(readFileSync("schema/config.v1.json", "utf8"));
    expect(Object.keys(schema.properties)).toEqual([...Object.keys(base.properties), ...KINDS]);
    expect(schema.$defs).toEqual(base.$defs);
  });

  it("orders entries by `order`, then file name; files without one come last", () => {
    const src = (order?: number) =>
      `${order === undefined ? "" : `export const order = ${order};\n`}export const resource = {};\n`;
    expect(orderOf(src(30))).toBe(30);
    expect(orderOf(src())).toBe(Number.POSITIVE_INFINITY);
    expect(
      entries(
        {
          "zeta.ts": src(10),
          "alpha.ts": src(20),
          "beta.ts": src(20),
          "new-b.ts": src(),
          "new-a.ts": src(),
          "_shared.ts": src(1),
          "x.test.ts": src(1),
          "index.generated.ts": src(1),
          "helper.ts": "export const other = 1;\n",
        },
        "resource",
        true,
      ),
    ).toEqual(["zeta", "alpha", "beta", "new-a", "new-b"]);
    // commands ignore order
    expect(entries({ "b.ts": src(1), "a.ts": src(2) }, "resource", false)).toEqual(["a", "b"]);
    expect(isEntry("a.ts", "export const kind = {};", "resource")).toBe(false);
  });

  it("a new file is listed with no edit to a shared file", () => {
    expect(ident("catalog-items", "resource")).toBe("catalogItemsResource");
    // a file named after a reserved word still gets a valid import name
    expect(ident("import", "command")).toBe("importCommand");
    expect(renderResources(["a", "x-y"])).toContain(
      'import { resource as xYResource } from "./x-y.ts";',
    );
    expect(renderResources(["a", "x-y"])).toContain("  aResource,\n  xYResource,\n];");
    expect(renderKinds(["flags", "newKind"])).toContain("  newKind: newKindKind,\n} satisfies");
    expect(renderCommands(["hello"])).toContain("  helloCommand,\n].flat();");
    // the kind's file name is its key in the config file
    expect(() => renderKinds(["not-a-key"])).toThrow(/named after its config key/);
  });

  it("the config schema is the base plus each kind's schema; a kind without one fails", () => {
    const doc = JSON.parse(
      renderSchema({ title: "t", properties: { version: { const: 1 } } }, [
        ["flags", { type: "array" }],
      ]),
    );
    expect(doc).toEqual({
      title: "t",
      properties: { version: { const: 1 }, flags: { type: "array" } },
    });
    expect(() => renderSchema({ properties: {} }, [["flags", undefined]])).toThrow(
      /flags\.ts: export `schema`/,
    );
  });

  it("a command that does not take the arguments leaves the word to the resource table", async () => {
    // `audience` is a command only for `members`; any other verb is the audiences resource (its
    // alias), which gets as far as needing a login
    const r = await cli("audience", "list");
    expect(r.code).toBe(3);
    expect(r.text).not.toContain("unknown command");
    // a word that is neither a command nor a resource
    const none = await cli("nope", "list");
    expect(none.code).toBe(2);
    expect(none.text).toContain("unknown command: nope list");
    expect((await cli("version")).code).toBe(0);
  });
});
