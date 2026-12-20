import { str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { outputMode } from "../output.ts";

const USE = `bivrotha warehouse contracts [--dataset events|profiles|audience_membership|consent_receipts]
  Prints the column contract of every exportable dataset, by version (GET /warehouse/exports/contracts):
  the columns with their types, which version is current and the sunset of a deprecated one.
  An export keeps its version until it is moved (bivrotha warehouse-exports update <id> --data
  '{"contractVersion":2}'); every run also writes _contract.json next to its files.`;

/** One row per column of every version: dataset, version, status, column, type, nullable. */
export function contractRows(answer: {
  datasets?: Record<
    string,
    {
      versions?: {
        version: number;
        status: string;
        sunsetAt?: string;
        columns: { name: string; type: string; nullable: boolean }[];
      }[];
    }
  >;
}): Record<string, unknown>[] {
  return Object.entries(answer.datasets ?? {}).flatMap(([dataset, d]) =>
    (d.versions ?? []).flatMap((v) =>
      v.columns.map((c) => ({
        dataset,
        version: v.version,
        status: v.sunsetAt ? `${v.status} (until ${v.sunsetAt.slice(0, 10)})` : v.status,
        column: c.name,
        type: c.type,
        nullable: c.nullable,
      })),
    ),
  );
}

/**
 * `bivrotha warehouse contracts`: the versioned column contracts of the export datasets. Any other
 * `warehouse ...` words go to the management resources of that name.
 */
export const command: Command = {
  names: ["warehouse"],
  when: (a) => a.pos[1] === "contracts",
  summary: "warehouse export column contracts: warehouse contracts [--dataset d]",
  help: { warehouse: USE },
  complete: { warehouse: ["contracts"] },
  run: async (e) => {
    const dataset = str(e.args, "--dataset");
    if (e.args.flags.get("--dataset") === true) throw usage("--dataset needs a value");
    const answer = (await client(e.ctx(), e.fetch).mgmt("GET", "warehouse/exports/contracts", {
      query: dataset ? { dataset } : {},
    })) as Parameters<typeof contractRows>[0];
    return outputMode(e.args) === "table" ? contractRows(answer) : answer;
  },
};
