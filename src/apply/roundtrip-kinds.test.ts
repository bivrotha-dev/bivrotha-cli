import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { toConfig } from "../commands/config.ts";
import { yamlDoc } from "../output.ts";
import { type Api, applyChanges, fetchLive, planAgainstLive } from "./client.ts";
import { adapter, KINDS, type Kind } from "./kinds.ts";
import { configFromRaw } from "./plan.ts";
import { checkJsonSchema, configSchema } from "./validate.ts";
import { parseYaml } from "./yaml.ts";

const SPEC = fileURLToPath(new URL("../../../openapi/management.json", import.meta.url));
const haveSpec = existsSync(SPEC);
type Obj = Record<string, unknown>;
const spec: { paths: Record<string, Record<string, Obj>> } = haveSpec
  ? JSON.parse(readFileSync(SPEC, "utf8"))
  : { paths: {} };

/**
 * A fake management API that holds any plain collection: GET lists what is stored under the path
 * (query ignored), POST adds a row with an id, PUT/PATCH on `<path>/<id>` replaces or merges it, a
 * PUT on the collection upserts by name, DELETE removes. Kinds whose API is a document, a singleton
 * or a multi-step write cannot live in it; they are listed in UNCOVERED with the reason.
 */
function fake(seed: Record<string, Obj[]> = {}) {
  const store = new Map<string, Obj[]>(Object.entries(seed));
  let n = 100;
  const rows = (b: string) => store.get(b) ?? store.set(b, []).get(b) ?? [];
  const http: Api["http"] = async (url, i) => {
    const full = url.split("/api/v1/")[1] ?? "";
    const [path = "", qs = ""] = full.split("?");
    const m = i?.method ?? "GET";
    const b = i?.body ? (JSON.parse(i.body) as Obj) : undefined;
    const ok = (v: unknown) => ({ ok: true, status: 200, json: async () => v });
    const q = new URLSearchParams(qs);
    const seg = path.split("/");
    // the collection is the longest stored prefix; the rest is an id
    let base = path;
    let id: string | undefined;
    if (!store.has(base) && seg.length > 1 && store.has(seg.slice(0, -1).join("/"))) {
      base = seg.slice(0, -1).join("/");
      id = seg.at(-1);
    }
    if (m === "GET") return ok(rows(base));
    if (m === "POST") {
      rows(base).push({ id: `n${++n}`, ...b });
      return ok({ id: `n${n}` });
    }
    const list = rows(base);
    const at = list.findIndex((r) => (id ? r.id === id : r.name === b?.name));
    if (m === "DELETE") {
      if (at >= 0) list.splice(at, 1);
      return ok({});
    }
    const row = { ...(at >= 0 ? list[at] : { id: `n${++n}` }), ...b };
    if (at >= 0) list[at] = row;
    else list.push(row);
    void q;
    return ok(row);
  };
  const api: Api = { base: "http://x", token: "t", org: "o", http };
  return { api, store };
}

/** The calls an adapter makes, to learn its collection path and how its create is addressed. */
async function paths(kind: Kind) {
  const a = adapter(kind);
  const calls: { m: string; p: string }[] = [];
  const ctx = {
    call: async (m: string, p: string) => {
      calls.push({ m, p });
      return m === "GET" ? [] : {};
    },
    props: new Map(),
  };
  try {
    await a.list(ctx as never, []);
  } catch {
    // a kind that cannot list without a property has no collection for the fake
  }
  const list = calls.find((c) => c.m === "GET")?.p.split("?")[0];
  calls.length = 0;
  try {
    await a.create(ctx as never, { name: "x" } as never);
  } catch {
    // the calls made before it threw are what matters
  }
  const create = calls.find((c) => c.m !== "GET");
  return { list, create };
}

/** The example body the OpenAPI gives for the kind's create, cut to the fields the config file takes. */
function fixture(
  kind: Kind,
  create: { m: string; p: string } | undefined,
  n: number,
): Obj | undefined {
  if (!create) return undefined;
  const norm = (p: string) => p.replace(/\{[^}]*\}/g, "{}");
  const want = norm(`/${create.p.split("?")[0]}`);
  const key = Object.keys(spec.paths).find((p) => norm(p) === want);
  const body = (spec.paths[key ?? ""]?.[create.m.toLowerCase()]?.requestBody as Obj | undefined)
    ?.content as Obj | undefined;
  const ex = (body?.["application/json"] as { example?: Obj } | undefined)?.example;
  if (!ex) return undefined;
  const schema = (configSchema().properties as Obj)[kind] as Obj;
  const props = ((schema?.items as Obj | undefined)?.properties ?? {}) as Obj;
  const item = Object.fromEntries(Object.entries(ex).filter(([k]) => k in props));
  item.name = `rt ${n}`;
  return checkJsonSchema(item, (schema.items ?? {}) as never, { root: configSchema() }).length
    ? undefined
    : item;
}

/**
 * Why a kind cannot live in the generic fake, or undefined when it can. The categories:
 * `document` (a singleton or per-property document written with one PUT, no collection to list),
 * `write-path` (its create is not a POST or PUT to the path it lists), `no-example` (the OpenAPI has no
 * create example that is a valid config item).
 */
async function cannotHold(kind: Kind) {
  const { list, create } = await paths(kind);
  const one = fixture(kind, create, 1);
  const two = fixture(kind, create, 2);
  const why =
    !list || adapter(kind).singleton
      ? "document"
      : !create || (create.m !== "POST" && create.m !== "PUT") || list !== create.p.split("?")[0]
        ? "write-path"
        : !one || !two
          ? "no-example"
          : undefined;
  return { why, list, one, two };
}

/** Kinds the generic collection fake cannot hold, with the category above. A kind in neither place fails the test. */
export const UNCOVERED: Record<string, string> = {
  propertyOrigins: "document",
  propertyAppClients: "document",
  propertyWriteProof: "document",
  org: "document",
  vocabulary: "document",
  flags: "document",
  experiments: "write-path",
  journeySettings: "document",
  analyticsSettings: "document",
  predictions: "no-example",
  connectors: "write-path",
  connectorInbound: "write-path",
  catalog: "no-example",
  recommendationSlots: "no-example",
  catalogFeeds: "no-example",
  catalogCategoryMap: "no-example",
  catalogSynonyms: "no-example",
  alertChannels: "no-example",
  dashboards: "write-path",
  lookalike: "document",
  lookalikeSeeds: "write-path",
  identityRules: "document",
  identityPropertyRules: "document",
  lookalikeUrlMap: "document",
  memberPolicy: "document",
  rightsPolicy: "document",
  preferenceCentre: "document",
  warehouseConnections: "no-example",
  warehouseModels: "write-path",
  computedTraitSets: "write-path",
  computedTraits: "no-example",
  scores: "write-path",
  warehouseExports: "write-path",
  groupBenchmarks: "no-example",
  attributionTouchTypes: "no-example",
  attributionCodes: "no-example",
  attributionSettings: "document",
  campaignLinks: "no-example",
  consentGroups: "document",
  consent: "document",
  consentKeys: "document",
  consentCategoryMap: "document",
  consentScope: "document",
  retention: "no-example",
  storeRetention: "no-example",
  sdkConfig: "document",
  conversions: "document",
  eventPolicy: "document",
  schemaSettings: "no-example",
  recommend_settings: "document",
  catalog_triggers: "document",
  profileFixtures: "document",
  roles: "no-example",
  mappingValues: "document",
  preferenceDefinitions: "no-example",
  preferenceTopics: "no-example",
  handoff: "write-path",
  mappings: "document",
  keys: "write-path",
  identityKinds: "no-example",
  networkControls: "document",
  profilePanel: "document",
  customAspects: "write-path",
  aspectMappings: "no-example",
  aspectOverrides: "write-path",
  milestones: "document",
  explainTemplates: "no-example",
  profileChanges: "document",
  interestSettings: "document",
  eventUnits: "no-example",
  analyticsDimensions: "document",
  riskFlagKeys: "no-example",
  logDrains: "no-example",
};

const exportOf = async (api: Api, kind: Kind) =>
  yamlDoc(toConfig(await fetchLive(api, [kind])).config);

/**
 * Kinds that look like a plain collection but whose real write is more than the fake does (a second
 * request for labels, a definition published as a version, a key made of two fields...). The test
 * checks each still fails here, so one that starts to pass has to leave this list.
 */
export const FAKE_LIMIT: Record<string, string> = {
  properties: "second export differs (labels and description go through a second route)",
  destinations: "plan of the export is not empty (destination config comes back as digests)",
  webhooks: "duplicate identity: a webhook's key is its URL",
  schemas: "second export differs",
  journeys: "second export differs (the definition is published as a version)",
  profileStateRules: "export lost an item",
  users: "duplicate identity: a user's key is email and scope",
  teams: "item without name",
  hostnames: "export lost an item",
};

/** The round trip of one kind through the fake; the problem found, or undefined when it holds. */
async function trip(kind: Kind): Promise<string | undefined> {
  const { list, one, two } = await cannotHold(kind);
  try {
    const source = fake({
      [list as string]: [
        { id: "s1", ...one },
        { id: "s2", ...two },
      ],
    });
    const first = await exportOf(source.api, kind);
    if ((parseYaml(first) as Record<string, unknown[]>)[kind]?.length !== 2)
      return "export lost an item";
    const empty = fake({ [list as string]: [] });
    const desired = configFromRaw(parseYaml(first) as Obj);
    await applyChanges(empty.api, await planAgainstLive(empty.api, desired, false));
    if ((await exportOf(empty.api, kind)) !== first) return "second export differs";
    const left = await planAgainstLive(source.api, desired, true);
    return left.length ? "plan of the export is not empty" : undefined;
  } catch (e) {
    return String(e).slice(0, 80);
  }
}

describe.skipIf(!haveSpec)("export -> apply to an empty org -> export, for every kind", () => {
  it.each([...KINDS])("%s", async (kind) => {
    const { why } = await cannotHold(kind);
    if (why) {
      expect(
        UNCOVERED[kind],
        `${kind} has no round-trip coverage (${why}): give it a fixture the fake can hold, or list it in UNCOVERED`,
      ).toBe(why);
      return;
    }
    expect(UNCOVERED[kind], `${kind} can be held now: remove it from UNCOVERED`).toBeUndefined();
    const problem = await trip(kind);
    if (FAKE_LIMIT[kind])
      expect(problem, `${kind} round-trips now: remove it from FAKE_LIMIT`).toBeDefined();
    else expect(problem, `${kind} does not round-trip`).toBeUndefined();
  });
});
