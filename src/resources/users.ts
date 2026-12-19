import { usage } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 310;

export const resource: Resource = {
  name: "users",
  aliases: ["user", "members"],
  path: "users",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  update: "PATCH",
  orgBody: true,
  actions: {
    sessions: ["GET", "sessions"],
    "revoke-sessions": ["DELETE", "sessions"],
    "sign-out": ["DELETE", "sessions"],
    tokens: ["GET", "tokens"],
    "reset-mfa": ["DELETE", "mfa"],
  },
  custom: {
    "revoke-token": (c, a) => {
      const id = a.pos[2];
      const tokenId = a.pos[3];
      if (!id || !tokenId) throw usage("bivrotha users revoke-token <userId> <tokenId>");
      return c.mgmt(
        "DELETE",
        `users/${encodeURIComponent(id)}/tokens/${encodeURIComponent(tokenId)}`,
      );
    },
  },
  note:
    'update <userId> --data \'{"role":"admin"}\' changes the role; ' +
    "delete removes the member; create adds an existing user, invitations create invites by email\n  " +
    "sessions <userId> lists the member's live sessions and tokens (how each was opened, last " +
    "used, from where); revoke-sessions <userId> ends them all; reset-mfa <userId> clears their " +
    "authenticator and recovery codes after a lost phone (not for the break-glass owner of an org " +
    "that requires SSO); one session: bivrotha api DELETE /users/<userId>/sessions/<sessionId>\n  " +
    "tokens <userId> lists the member's tokens that can act in this org (name, scopes, expiry, " +
    "last used and from where; never the token); revoke-token <userId> <tokenId> ends one for " +
    "this org; sign-out <userId> ends every session and token here (alias of revoke-sessions); " +
    "a credential that also serves another org of the member stays valid there. delete prints " +
    "what the removal settled: revoked tokens and sessions, cancelled approvals, reassigned " +
    "reports; bivrotha api DELETE \"/users/<userId>?revokeTokens=all\" also deletes every token of " +
    "a SCIM-provisioned person who belongs to no other org",
};
