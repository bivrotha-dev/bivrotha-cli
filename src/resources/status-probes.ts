import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 417;

export const resource: Resource = {
  name: "status-probes",
  aliases: ["probes"],
  path: "status/probes",
  verbs: ["list"],
  key: "path",
  flagQuery: {
    "--component": "component",
    "--region": "region",
    "--from": "from",
    "--to": "to",
    "--bucket": "bucket",
  },
  why: {
    get: "list the windows, narrowed with --component, --region, --from, --to and --bucket",
    create: "the external prober writes probe results; they are not entered by hand",
    update: "the external prober writes probe results; they are not entered by hand",
    delete: "probe windows are kept 400 days",
  },
  note:
    "the external prober's results in 5-minute windows (--bucket 5m|1h|1d): probes, failures and " +
    "probe latency per component and region; public, no token needed",
};
