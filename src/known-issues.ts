import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Fetch } from "./http.ts";
import { VERSION } from "./meta.ts";

/** One entry of GET /api/v1/known-issues (the fields doctor prints). */
export interface KnownIssue {
  id: string;
  title: string;
  area: string;
  affects?: { package?: string; versions?: string; route?: string };
  workaround?: string;
  docs?: string;
}

/** The area of the known-issues list a failed doctor check points at. */
export const CHECK_AREA: Record<string, string> = {
  token: "management",
  org: "management",
  property: "management",
  domain: "management",
  "edge key": "edge",
  "edge write": "edge",
  clock: "edge",
  "round trip": "edge",
  profile: "edge",
};

const SEMVER = /\d+\.\d+\.\d+/;

/**
 * The `@bivrotha/*` packages of the project in `dir`, with the installed version (node_modules),
 * else the one package.json declares, else "" when neither is a plain version. The CLI itself is
 * always in the list.
 */
export function detectSdks(dir: string): Record<string, string> {
  const out: Record<string, string> = { "@bivrotha/cli": VERSION };
  const read = (p: string): Record<string, unknown> | undefined => {
    try {
      if (!existsSync(p)) return undefined;
      return JSON.parse(readFileSync(p, "utf8")) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  };
  const pkg = read(join(dir, "package.json"));
  for (const sect of ["dependencies", "devDependencies"]) {
    const deps = (pkg?.[sect] ?? {}) as Record<string, unknown>;
    for (const [name, range] of Object.entries(deps)) {
      if (!name.startsWith("@bivrotha/") || name === "@bivrotha/cli") continue;
      const installed = read(join(dir, "node_modules", name, "package.json"))?.version;
      out[name] = SEMVER.exec(String(installed ?? range))?.[0] ?? "";
    }
  }
  return out;
}

/**
 * Open known issues that affect this setup: those of each package at its version, and those of
 * the areas where a check failed. Throws when the list cannot be read (offline, old server).
 */
export async function relevantIssues(
  apiUrl: string,
  f: Fetch,
  packages: Record<string, string>,
  areas: string[],
  timeoutMs = 3000,
): Promise<KnownIssue[]> {
  const queries = [
    ...Object.entries(packages).map(([name, version]) => {
      const q = new URLSearchParams({ package: name });
      if (version) q.set("version", version);
      return q.toString();
    }),
    ...[...new Set(areas)].map((a) => `area=${encodeURIComponent(a)}`),
  ];
  const one = async (q: string): Promise<KnownIssue[]> => {
    const r = await f(`${apiUrl}/api/v1/known-issues?status=open&${q}`, {
      method: "GET",
      headers: { accept: "application/json", "user-agent": "bivrotha-cli" },
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const j = JSON.parse(await r.text()) as { issues?: KnownIssue[] };
    return Array.isArray(j.issues) ? j.issues : [];
  };
  let timer: unknown;
  const timeout = new Promise<never>((_res, rej) => {
    timer = setTimeout(() => rej(new Error(`no answer within ${timeoutMs / 1000}s`)), timeoutMs);
  });
  try {
    const all = await Promise.race([Promise.all(queries.map(one)), timeout]);
    const byId = new Map<string, KnownIssue>();
    for (const i of all.flat()) if (i && typeof i.id === "string") byId.set(i.id, i);
    return [...byId.values()];
  } finally {
    clearTimeout(timer);
  }
}
