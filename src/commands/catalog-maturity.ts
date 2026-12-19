import { usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { explicitMode } from "../output.ts";

const USE = `bivrotha destinations catalog | bivrotha connectors catalog
  The catalog with how far each driver has been proven against the live vendor (IN-28):
  fixture (never run live), verified or ga, the date of the last pass, and the API version it targets.
  --output json|yaml carries every field (categories, purposes, mapping).`;

interface Entry {
  id: string;
  name?: string;
  category?: string;
  maturity?: string;
  apiVersion?: string;
  lastVerifiedAt?: string | null;
}

/** What the MATURITY column says: fixture when nothing is recorded, else the level and the day of the last pass. */
export const maturityCell = (e: Pick<Entry, "maturity" | "lastVerifiedAt">): string =>
  e.maturity === "verified" || e.maturity === "ga"
    ? `${e.maturity}${e.lastVerifiedAt ? ` ${e.lastVerifiedAt.slice(0, 10)}` : ""}`
    : "fixture";

/** `destinations catalog` / `connectors catalog` (GET /destinations/catalog, /connectors/catalog) with a MATURITY column. */
export const command: Command = {
  names: ["destinations", "destination", "dest", "connectors", "connector"],
  when: (a) => a.pos[1] === "catalog",
  summary: "destinations catalog | connectors catalog: every driver and how far it is proven live",
  run: async (e) => {
    if (e.args.pos.length > 2) throw usage(USE);
    const kind = e.args.pos[0]?.startsWith("conn") ? "connectors" : "destinations";
    const res = (await client(e.ctx(), e.fetch).mgmt("GET", `${kind}/catalog`)) as {
      items?: Entry[];
    };
    const mode = explicitMode(e.args);
    if (mode && mode !== "table") return res;
    return (res.items ?? []).map((i) => ({
      id: i.id,
      name: i.name ?? "",
      ...(kind === "destinations" ? { category: i.category ?? "" } : {}),
      maturity: maturityCell(i),
      apiVersion: i.apiVersion ?? "",
    }));
  },
};
