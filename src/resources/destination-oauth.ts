import { has, need, str } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1260;

const enc = encodeURIComponent;
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
type Started = { authorizeUrl: string; state: string; expiresAt: string };

/** IN-18: connect a destination's vendor account through the hosted OAuth flow. */
export const resource: Resource = {
  name: "destination-oauth",
  aliases: ["connect"],
  path: "destinations",
  verbs: [],
  key: "path",
  why: {
    list: "`destinations get <id>` shows whether its account is connected (oauth.connected)",
    get: "`destinations get <id>` shows whether its account is connected (oauth.connected)",
    create: "connect starts the hosted flow",
    update: "connect again to replace the account, disconnect to remove it",
    delete: "disconnect removes the connection",
  },
  note:
    "connect <destinationId> [--redirect-after /integrations] [--wait] prints the vendor's consent URL " +
    "(open it in a browser; valid 10 minutes); --wait polls the destination until its oauth.connected is true. " +
    "disconnect <destinationId> revokes the refresh token at the vendor where it can and removes the tokens. " +
    "Only for catalog entries whose `oauth.connect` is true (see `destinations catalog`); " +
    "others take refresh_token, client_id and client_secret as config.",
  custom: {
    connect: async (c, a) => {
      const id = need(a, 2, "bivrotha destination-oauth connect <destinationId> [--wait]");
      const after = str(a, "--redirect-after");
      const started = (await c.mgmt("POST", `destinations/${enc(id)}/oauth/start`, {
        body: after ? { redirectAfter: after } : {},
      })) as Started;
      if (!has(a, "--wait")) return started;
      process.stderr.write(`Open this URL to connect ${id}:\n${started.authorizeUrl}\n`);
      const until = Date.parse(started.expiresAt);
      for (;;) {
        const d = (await c.mgmt("GET", `destinations/${enc(id)}`)) as {
          oauth?: { connected?: boolean; mode?: string };
        };
        if (d.oauth?.connected && d.oauth.mode !== "static_token") return d;
        if (Date.now() > until)
          throw new Error("not connected before the link expired; run connect again");
        await sleep(2000);
      }
    },
    disconnect: (c, a) =>
      c.mgmt(
        "DELETE",
        `destinations/${enc(need(a, 2, "bivrotha destination-oauth disconnect <destinationId>"))}/oauth`,
      ),
  },
};
