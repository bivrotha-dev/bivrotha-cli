import { readFileSync } from "node:fs";
import { parseYaml } from "../apply/yaml.ts";
import { CliError, EXIT, has, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { type Client, client } from "../http.ts";
import type { Env } from "./env.ts";

const HELP = `bivrotha suite connect --all [--file suite.yaml]
bivrotha suite connect <integration> ... [--file suite.yaml]
  Links the billing identity, then per product: creates its source and destination, hands the signing
  secrets to the product and verifies both directions. The product must serve the connect contract
  (docs: integrations/suite-connect). Exit code 1 when any product is not verified.
  suite.yaml:
    billing:                            # optional
      platform: <slug>
      externalRef: <account id there>
    products:
      - integration: <catalog id>
        url: https://<the product>
        tokenEnv: PRODUCT_TOKEN         # environment variable holding the product's API token
        propertyId: <property uuid>`;

export interface Product {
  integration: string;
  url: string;
  tokenEnv: string;
  propertyId: string;
}
export interface Suite {
  billing?: Record<string, string>;
  products: Product[];
}

export function readSuite(path: string): Suite {
  let doc: unknown;
  try {
    const text = readFileSync(path, "utf8");
    doc = /\.json$/i.test(path) ? JSON.parse(text) : parseYaml(text);
  } catch (err) {
    throw new CliError(
      `cannot read ${path}: ${err instanceof Error ? err.message : err}`,
      EXIT.USAGE,
    );
  }
  const s = doc as Suite | null;
  const bad = (m: string) => new CliError(`${path}: ${m}`, EXIT.USAGE);
  if (!Array.isArray(s?.products) || !s.products.length) throw bad("needs a `products` list");
  for (const p of s.products) {
    for (const k of ["integration", "url", "tokenEnv", "propertyId"] as const)
      if (typeof p?.[k] !== "string" || !p[k]) throw bad(`every product needs \`${k}\``);
    // the token and the signing secrets travel to it
    if (!p.url.startsWith("https://")) throw bad(`${p.integration}: url must be https`);
  }
  return s;
}

/** One call of the product's connect contract. */
async function product(e: Env, p: Product, method: string, token: string, body?: unknown) {
  const url = `${p.url.replace(/\/+$/, "")}/.well-known/bivrotha`;
  const r = await e.fetch(url, {
    method,
    redirect: "error",
    headers: {
      authorization: `Bearer ${token}`,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!r.ok) throw new Error(`${method} ${url}: ${r.status}`);
  const text = await r.text();
  return (text ? JSON.parse(text) : {}) as { sourceKey?: string; endpointUrl?: string | null };
}

interface Source {
  sourceKey: string;
  verifiedAt: string | null;
}
const sourcesOf = async (api: Client, id: string): Promise<Source[]> => {
  const list = (await api.mgmt("GET", "integrations")) as
    | { id: string; sources?: Source[] }[]
    | { items: { id: string; sources?: Source[] }[] };
  const all = Array.isArray(list) ? list : list.items;
  return all.find((i) => i.id === id)?.sources ?? [];
};

async function connectOne(e: Env, api: Client, org: string, p: Product) {
  const token = e.env[p.tokenEnv];
  if (!token) throw new Error(`set ${p.tokenEnv}`);
  // ask the product first: nothing is created for a product that does not answer
  const theirs = await product(e, p, "GET", token);
  if (!theirs.sourceKey) throw new Error("the product named no sourceKey");
  const existing = (await sourcesOf(api, p.integration)).find(
    (s) => s.sourceKey === theirs.sourceKey,
  );
  if (existing)
    return {
      integration: p.integration,
      status: "already_connected",
      in: existing.verifiedAt ? "verified" : "not_verified",
    };
  const made = (await api.mgmt("POST", "integrations", {
    body: {
      orgId: org,
      connections: [
        {
          integration: p.integration,
          propertyId: p.propertyId,
          sourceKey: theirs.sourceKey,
          ...(theirs.endpointUrl ? { outbound: { endpointUrl: theirs.endpointUrl } } : {}),
        },
      ],
    },
  })) as {
    connections: {
      ingestUrl: string;
      secret: string;
      outbound?: { destinationId: string; signingSecret: string };
    }[];
  };
  const c = made.connections[0];
  if (!c) throw new Error("no connection created");
  const secrets = {
    ingestUrl: c.ingestUrl,
    sourceSecret: c.secret,
    ...(c.outbound ? { signingSecret: c.outbound.signingSecret } : {}),
  };
  try {
    // the product stores the secrets and posts its conformance ping before it answers
    await product(e, p, "POST", token, secrets);
  } catch (err) {
    // the secrets are answered once: keep them so the operator can paste them into the product
    return {
      integration: p.integration,
      status: "handover_failed",
      error: (err as Error).message,
      ...secrets,
    };
  }
  const verified = (await sourcesOf(api, p.integration)).some(
    (s) => s.sourceKey === theirs.sourceKey && s.verifiedAt,
  );
  let out = "none";
  if (c.outbound) {
    const t = (await api.mgmt("POST", `destinations/${c.outbound.destinationId}/test`, {
      body: {},
    })) as { ok?: boolean };
    out = t.ok ? "verified" : "not_verified";
  }
  return {
    integration: p.integration,
    status: "connected",
    in: verified ? "verified" : "not_verified",
    out,
  };
}

async function run(e: Env): Promise<unknown> {
  const names = e.args.pos.slice(2);
  if (!names.length && !has(e.args, "--all")) throw usage(HELP);
  const suite = readSuite(str(e.args, "--file") ?? "suite.yaml");
  const unknown = names.filter((n) => !suite.products.some((p) => p.integration === n));
  if (unknown.length)
    throw new CliError(`not in the suite file: ${unknown.join(", ")}`, EXIT.USAGE);
  const ctx = e.ctx();
  if (!ctx.org)
    throw new CliError("suite connect needs an org: pass --org or set BIVROTHA_ORG", EXIT.USAGE);
  const api = client(ctx, e.fetch);
  if (suite.billing)
    await api.mgmt("PUT", "billing/identity", {
      body: { ...suite.billing, autoConnect: false },
    });
  const products: Record<string, unknown>[] = [];
  for (const p of suite.products) {
    if (names.length && !names.includes(p.integration)) continue;
    // one product's failure does not stop the others
    products.push(
      await connectOne(e, api, ctx.org, p).catch((err: Error) => ({
        integration: p.integration,
        status: "failed",
        error: err.message,
      })),
    );
  }
  e.io.out(JSON.stringify({ products }, null, 2));
  const ok = products.every(
    (p) =>
      (p["status"] === "connected" || p["status"] === "already_connected") &&
      p["in"] === "verified" &&
      p["out"] !== "not_verified",
  );
  return ok ? 0 : 1;
}

/** C9.1: connect the suite in one command. */
export const command: Command = {
  names: ["suite"],
  when: (a) => a.pos[1] === "connect",
  run,
  summary: "suite connect --all: connect every product of suite.yaml and verify each direction",
  help: { suite: HELP },
  complete: { suite: ["connect"] },
};
