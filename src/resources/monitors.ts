import { str, usage } from "../args.ts";
import { readBody } from "../resources.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 470;

const USE =
  "bivrotha monitors create --name <name> (--event <name> | --source <id> | --key <id>) " +
  "[--rule both|drop_to_zero|drop|spike|any|silent] [--window <minutes> | --silent-minutes <minutes>] " +
  "[--active-hours <from>-<to>] [--metric <metric> --params '{...}'] --to <email-or-https-url>[,...]\n" +
  "   (or --data '{...}')";

const int = (a: Parameters<typeof str>[0], flag: string) => {
  const v = str(a, flag);
  if (v === undefined) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n)) throw usage(`${flag} must be a whole number\n${USE}`);
  return n;
};

/** A channel for each address or https URL in `--to`. */
const channels = (to: string) =>
  to
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean)
    .map((x) =>
      x.startsWith("https://") ? { kind: "webhook", url: x } : { kind: "email", to: x },
    );

export const resource: Resource = {
  name: "monitors",
  aliases: ["monitor"],
  path: "analytics/monitors",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  orgBody: true,
  actions: { alerts: ["GET", "alerts"] },
  custom: {
    // OP-85: the target and the rule's minutes come from flags; --data still works and the flags win
    create: (c, a) => {
      const body: Record<string, unknown> = {
        ...(c.ctx.org ? { orgId: c.ctx.org } : {}),
        ...readBody(a),
      };
      const [event, sourceId, keyId] = [str(a, "--event"), str(a, "--source"), str(a, "--key")];
      if ([event, sourceId, keyId].filter((x) => x !== undefined).length > 1)
        throw usage(`give one of --event, --source and --key\n${USE}`);
      if (event !== undefined) body.target = { type: "event", event };
      if (sourceId !== undefined) body.target = { type: "source", sourceId };
      if (keyId !== undefined) body.target = { type: "key", keyId };
      const metric = str(a, "--metric");
      if (metric !== undefined) body.metric = metric;
      const params = str(a, "--params");
      if (params !== undefined) {
        try {
          body.params = JSON.parse(params);
        } catch {
          throw usage(`--params is a JSON object\n${USE}`);
        }
      }
      const rule = str(a, "--rule");
      if (rule !== undefined) body.rule = rule;
      const window = int(a, "--window");
      if (window !== undefined) body.windowMinutes = window;
      const silent = int(a, "--silent-minutes");
      if (silent !== undefined) {
        body.silentMinutes = silent;
        body.rule ??= "silent";
      }
      const hours = str(a, "--active-hours");
      if (hours !== undefined) {
        const m = /^(\d{1,2})-(\d{1,2})$/.exec(hours);
        if (!m) throw usage(`--active-hours is <from>-<to> in UTC hours, e.g. 8-18\n${USE}`);
        body.activeHours = { fromHour: Number(m[1]), toHour: Number(m[2]) };
      }
      const to = str(a, "--to");
      if (to !== undefined) body.channels = channels(to);
      const src = body.source as { kind?: string } | undefined;
      const sourced = src?.kind === "report" || src?.kind === "audience";
      const volume = (body.metric ?? "event_volume") === "event_volume" && !sourced;
      if (!body.name || (volume && !(body.target || body.event)) || !body.channels) throw usage(USE);
      return c.mgmt("POST", "analytics/monitors", { query: {}, body });
    },
  },
  note:
    "monitors of an event, a source (--source <id>) or an API key (--key <id>): drop to zero, spike, or " +
    "silent (no event for --silent-minutes); windows start at 5 minutes (--window). With --metric " +
    "rec_fallback_share, rec_ctr_drop, catalog_stale or rec_fold_late and --params '{...}' they watch " +
    "recommendation quality instead (--source or --key then adds a silence check). --active-hours " +
    "limits any of them to some UTC hours. --rule drop|any with --data '{\"dropFactor\":0.4}' fires " +
    "when the value is 40% below its baseline; --data also takes baseline (mean_7d|same_hour_weekday), " +
    "filters, notifyRecovery and source ({\"kind\":\"report\",\"reportId\":\"...\",\"value\":\"total\"} or " +
    "{\"kind\":\"audience\",\"audienceId\":\"...\"}, windows up to 10080 minutes). " +
    "update <id> --data '{\"paused\":true}' pauses one; alerts <id> lists what it fired, newest first " +
    "(including `recovered`)",
};
