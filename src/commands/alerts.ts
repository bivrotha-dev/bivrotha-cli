import { type Args, CliError, EXIT, has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import type { Env } from "./env.ts";

export const ALERTS_HELP = `bivrotha alerts list [--state open|acked|snoozed|resolved|all] [--property id] [--kind k] [--severity s] [--since t] [--limit n] [--cursor c]
bivrotha alerts get <id>
bivrotha alerts ack <id> [--comment note]      stop re-notifying; the alert still resolves itself
bivrotha alerts unack <id>                     take an acknowledgement or a snooze back
bivrotha alerts snooze <id> (--minutes n | --until <time>)   quiet for 5 minutes to 7 days, then one notice if it still fires
bivrotha alerts kinds [--category c] [--scope property|org]   every alert kind: severity, scope, default rule, example payload
bivrotha alerts rules get [--property id]      every alert kind with its threshold, window, severity and mute
bivrotha alerts rules set <kind> --data '{"threshold":10,"windowMinutes":60,"mutedUntil":"2026-12-20T00:00:00Z"}' [--property id]
bivrotha alerts rules set --data '{"renotifyMinutes":30,"rules":[...]}'   several rules, or the org's re-notify default
bivrotha alerts rules reset <kind> [--property id]   remove the override of one kind
bivrotha alerts channels update <id> [--name n] [--target t] [--filter '{"environments":["prod"],"minSeverity":"critical"}'] [--enable|--disable]
bivrotha alerts channels test <id> [--kind k] [--severity s] [--property id] [--status firing|resolved]
  Alerts are instances with an id, a state and a fingerprint (open, acked, snoozed, resolved). In a rule a
  null resets a field to the default. A channel's filter limits what it receives (propertyIds, environments,
  kinds, minSeverity); \`channels test\` sends a test alert through it and prints what the endpoint answered.`;

const json = (a: Args, flag: string): Record<string, unknown> | undefined => {
  const v = str(a, flag);
  if (v === undefined) return undefined;
  try {
    const o: unknown = JSON.parse(v);
    if (o && typeof o === "object" && !Array.isArray(o)) return o as Record<string, unknown>;
  } catch {
    // reported below
  }
  throw new CliError(`${flag} must be a JSON object`, EXIT.USAGE);
};

const pick = (a: Args, pairs: [flag: string, key: string][]): Record<string, string> =>
  Object.fromEntries(
    pairs.flatMap(([flag, key]) => {
      const v = str(a, flag);
      return v === undefined ? [] : [[key, v]];
    }),
  );

const enc = encodeURIComponent;

export async function alerts(e: Env): Promise<unknown> {
  const a = e.args;
  const c = client(e.ctx(), e.fetch);
  const sub = a.pos[1];
  const property = str(a, "--property");
  switch (sub) {
    case "list":
      return c.mgmt("GET", "observability/alerts", {
        query: {
          ...pick(a, [
            ["--state", "state"],
            ["--kind", "kind"],
            ["--severity", "severity"],
            ["--since", "since"],
            ["--limit", "limit"],
            ["--cursor", "cursor"],
          ]),
          ...(str(a, "--property") ? { propertyId: str(a, "--property") as string } : {}),
        },
      });
    case "get":
      return c.mgmt("GET", `observability/alerts/${enc(need(a, 2, "bivrotha alerts get <id>"))}`);
    case "ack":
      return c.mgmt(
        "POST",
        `observability/alerts/${enc(need(a, 2, "bivrotha alerts ack <id>"))}/ack`,
        {
          body: str(a, "--comment") ? { note: str(a, "--comment") } : {},
        },
      );
    case "unack":
      return c.mgmt(
        "POST",
        `observability/alerts/${enc(need(a, 2, "bivrotha alerts unack <id>"))}/unack`,
      );
    case "snooze": {
      const id = need(a, 2, "bivrotha alerts snooze <id> (--minutes n | --until <time>)");
      const [m, u] = [str(a, "--minutes"), str(a, "--until")];
      if ((m === undefined) === (u === undefined))
        throw usage("bivrotha alerts snooze <id> (--minutes n | --until <time>)");
      return c.mgmt("POST", `observability/alerts/${enc(id)}/snooze`, {
        body: u !== undefined ? { until: u } : { minutes: Number(m) },
      });
    }
    case "kinds": {
      // the catalog is public and needs no credential, but the call carries one when there is one
      const { kinds } = (await c.mgmt("GET", "observability/alert-kinds")) as {
        kinds: { category: string; scope: string }[];
      };
      const [category, scope] = [str(a, "--category"), str(a, "--scope")];
      return {
        kinds: kinds.filter(
          (k) => (!category || k.category === category) && (!scope || k.scope === scope),
        ),
      };
    }
    case "rules":
      return rules(e, c, property);
    case "channels":
      return channels(e, c);
    default:
      throw usage(ALERTS_HELP);
  }
}

type C = ReturnType<typeof client>;

async function rules(e: Env, c: C, property: string | undefined): Promise<unknown> {
  const a = e.args;
  const query = property ? { propertyId: property } : {};
  switch (a.pos[2]) {
    case "get":
      return c.mgmt("GET", "observability/rules", { query });
    case "set": {
      const data = json(a, "--data");
      const kind = a.pos[3];
      if (!data) throw usage("bivrotha alerts rules set [<kind>] --data '<json>' [--property id]");
      const body = kind ? { rules: [{ kind, ...data }] } : data;
      return c.mgmt("PUT", "observability/rules", { query, body });
    }
    case "reset":
      return c.mgmt("DELETE", "observability/rules", {
        query: { ...query, kind: need(a, 3, "bivrotha alerts rules reset <kind> [--property id]") },
      });
    default:
      throw usage("bivrotha alerts rules get|set|reset");
  }
}

async function channels(e: Env, c: C): Promise<unknown> {
  const a = e.args;
  const id = need(a, 3, `bivrotha alerts channels ${a.pos[2] ?? "update|test"} <id>`);
  switch (a.pos[2]) {
    case "update": {
      if (has(a, "--enable") && has(a, "--disable")) throw usage("--enable or --disable, not both");
      const filter = json(a, "--filter");
      const body = {
        ...pick(a, [
          ["--name", "name"],
          ["--target", "target"],
        ]),
        ...(filter ? { filter } : {}),
        ...(has(a, "--enable") ? { active: true } : has(a, "--disable") ? { active: false } : {}),
      };
      if (!Object.keys(body).length) throw usage(ALERTS_HELP);
      return c.mgmt("PATCH", `observability/channels/${enc(id)}`, { body });
    }
    case "test":
      return c.mgmt("POST", `observability/channels/${enc(id)}/test`, {
        body: {
          ...pick(a, [
            ["--kind", "kind"],
            ["--severity", "severity"],
            ["--status", "status"],
          ]),
          ...(str(a, "--property") ? { propertyId: str(a, "--property") as string } : {}),
        },
      });
    default:
      throw usage("bivrotha alerts channels update|test <id>");
  }
}

export const command: Command = {
  names: ["alerts", "alert"],
  run: alerts,
  summary: "list|ack|snooze alerts, rules get|set, channels update|test",
  help: { alerts: ALERTS_HELP },
  complete: { alerts: ["list", "get", "ack", "unack", "snooze", "kinds", "rules", "channels"] },
};
