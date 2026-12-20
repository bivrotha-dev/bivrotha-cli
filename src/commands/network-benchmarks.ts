import { CliError, EXIT, has, str } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const NETWORK_BENCHMARKS_HELP = `bivrotha network benchmarks [--property <id>] [--series] [--from <date>] [--to <date>] [--interval day|week|month] [--format csv]
  Niche cohort benchmarks beside your own values and standing (GET /network-insights/benchmarks),
  computed from your production properties that share with the network. --series adds each metric's
  course over --from..--to (default the last 90 days, at most 730); --format csv prints it as CSV.`;

export const NETWORK_METRICS_HELP = `bivrotha network metrics
  Your benchmark metric proposals with status and the reviewer's note, and the metrics the network
  computes (GET /network-insights/metrics).`;

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** `bivrotha network benchmarks`: GET /network-insights/benchmarks. */
export async function networkBenchmarks(e: Env): Promise<unknown> {
  const format = str(e.args, "--format");
  if (format !== undefined && format !== "csv")
    throw new CliError("--format must be csv", EXIT.USAGE);
  const from = str(e.args, "--from");
  const to = str(e.args, "--to");
  for (const [f, v] of [
    ["--from", from],
    ["--to", to],
  ] as const)
    if (v !== undefined && !DAY.test(v))
      throw new CliError(`${f} must be a UTC date, YYYY-MM-DD`, EXIT.USAGE);
  const interval = str(e.args, "--interval");
  if (interval !== undefined && !["day", "week", "month"].includes(interval))
    throw new CliError("--interval must be day, week or month", EXIT.USAGE);
  const property = str(e.args, "--property");
  const series = has(e.args, "--series") || format === "csv" || from || to || interval;
  return client(e.ctx(), e.fetch).mgmt("GET", "network-insights/benchmarks", {
    query: {
      ...(property ? { propertyId: property } : {}),
      ...(series ? { series: "1" } : {}),
      ...(from ? { from } : {}),
      ...(to ? { to } : {}),
      ...(interval ? { interval } : {}),
      ...(format ? { format } : {}),
    },
  });
}

/** `bivrotha network metrics`: GET /network-insights/metrics. */
export const networkMetrics = (e: Env): Promise<unknown> =>
  client(e.ctx(), e.fetch).mgmt("GET", "network-insights/metrics");

export const command: Command = {
  names: ["network"],
  when: (a) => a.pos[1] === "benchmarks" || a.pos[1] === "metrics",
  run: (e) => (e.args.pos[1] === "benchmarks" ? networkBenchmarks(e) : networkMetrics(e)),
  summary: "network benchmarks [--series] | metrics: cohort benchmarks and the metrics proposed",
  complete: { network: ["benchmarks", "metrics"] },
};
