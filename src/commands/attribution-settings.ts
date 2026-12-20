import { str, usage } from "../args.ts";
import type { Command } from "../command.ts";
import { client } from "../http.ts";
import { readBody } from "../resources.ts";

const USE = `bivrotha attribution settings get
bivrotha attribution settings set [--data '{"channelRules":[...],"codeParams":[...]}' | --file settings.json] [--code-params ref,promo]
  How touches are grouped into channels and where a referral code is read from (AJ-98). A channel rule is
  {channel, when: {source?, medium?, referrerHost?, code?}}: the first rule a touch meets names its channel
  (up to 50), and rules apply to past touches too. --code-params are the URL parameters and event
  attributes a referral code is read from, in order (default ref,referral_code,partner,via). A part you
  leave out is kept. Needs property.manage to change.`;

/** `attribution settings get|set`: any other `attribution` word is not a command here. */
export const command: Command = {
  names: ["attribution"],
  when: (a) => a.pos[1] === "settings",
  summary: "`attribution settings get|set`: channel rules and referral-code parameters",
  help: { "attribution settings": USE },
  complete: { attribution: ["settings"] },
  async run(e) {
    const a = e.args;
    const op = a.pos[2];
    const c = client(e.ctx(), e.fetch);
    if (op === "get") return c.mgmt("GET", "analytics/attribution/settings");
    if (op !== "set") throw usage(USE);
    const params = str(a, "--code-params");
    const body = {
      ...(str(a, "--data") || str(a, "--file") ? readBody(a) : {}),
      ...(params
        ? {
            codeParams: params
              .split(",")
              .map((p) => p.trim())
              .filter(Boolean),
          }
        : {}),
    };
    if (!Object.keys(body).length) throw usage(USE);
    return c.mgmt("PUT", "analytics/attribution/settings", { body });
  },
};
