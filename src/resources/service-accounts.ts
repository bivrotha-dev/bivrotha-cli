import { str, usage } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 430;

const TOKEN_USE = "bivrotha service-accounts token <id> --name <name> [--expires-days 90]";

export const resource: Resource = {
  name: "service-accounts",
  aliases: ["service-account"],
  path: "service-accounts",
  verbs: ["list", "get", "create", "delete"],
  key: "path",
  getById: true,
  orgBody: true,
  custom: {
    // the body carries a number, which the generic action flags cannot send
    token: (c, a) => {
      const id = a.pos[2];
      const name = str(a, "--name");
      if (!id || !name) throw usage(TOKEN_USE);
      const days = str(a, "--expires-days");
      const n = days === undefined ? undefined : Number(days);
      if (n !== undefined && !Number.isInteger(n)) throw usage(TOKEN_USE);
      return c.mgmt("POST", `service-accounts/${encodeURIComponent(id)}/tokens`, {
        body: { name, ...(n === undefined ? {} : { expiresInDays: n }) },
      });
    },
  },
  why: { update: "name and role are set at creation; create a new account and delete this one" },
  note:
    'create --data \'{"name":"ci","role":"developer","tokenDays":90}\' (tokenDays also mints a first token); ' +
    "token <id> --name ci [--expires-days 90] mints an access token, printed once; delete <id> removes it",
};
