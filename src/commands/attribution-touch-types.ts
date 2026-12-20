import { has, need, str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";

const USE = `bivrotha attribution touch-types list
bivrotha attribution touch-types set <name> [--url-param p] [--attribute a.b] [--event name] [--id-attr id] [--campaign-attr campaign]
  [--lookback-days 1..365] [--weight 0..1] [--exposure] [--no-profile-trait] [--data '{...}' | --file f.json]
bivrotha attribution touch-types delete <name>
  The touch types attribution credits besides UTM, click-id and referrer touches (MK-53): a partner,
  a referral or affiliate code, a creator link. A type reads the id of its touch from a URL parameter,
  an event attribute or a named event; a \`touch\` event feeds any type. Needs property.manage to change.`;

const num = (a: Parameters<typeof str>[0], flag: string): number | undefined => {
  const v = str(a, flag);
  if (v === undefined) return undefined;
  if (v.trim() === "" || !Number.isFinite(Number(v))) throw usage(`${flag} is a number`);
  return Number(v);
};

/** `attribution touch-types list|set|delete`: any other `attribution` word is not a command here. */
export const command: Command = {
  names: ["attribution"],
  when: (a) => a.pos[1] === "touch-types",
  summary:
    "`attribution touch-types list|set|delete`: partners, codes and creator links as touches",
  help: { "attribution touch-types": USE },
  complete: { attribution: ["touch-types"] },
  async run(e) {
    const a = e.args;
    const op = a.pos[2];
    const c = client(e.ctx(), e.fetch);
    if (op === "list") return c.mgmt("GET", "analytics/attribution/touch-types");
    if (op === "delete")
      return c.mgmt("DELETE", "analytics/attribution/touch-types", {
        query: { name: need(a, 3, USE) },
      });
    if (op !== "set") throw usage(USE);
    const name = need(a, 3, USE);
    const flags: Record<string, unknown> = {
      urlParam: str(a, "--url-param"),
      attribute: str(a, "--attribute"),
      eventName: str(a, "--event"),
      idAttr: str(a, "--id-attr"),
      campaignAttr: str(a, "--campaign-attr"),
      lookbackDays: num(a, "--lookback-days"),
      weight: num(a, "--weight"),
      ...(has(a, "--exposure") ? { exposure: true } : {}),
      ...(has(a, "--no-profile-trait") ? { profileTrait: false } : {}),
    };
    const body = {
      ...(str(a, "--data") || str(a, "--file") ? readBody(a) : {}),
      ...Object.fromEntries(Object.entries(flags).filter(([, v]) => v !== undefined)),
      name,
    };
    return c.mgmt("PUT", "analytics/attribution/touch-types", { body });
  },
};
