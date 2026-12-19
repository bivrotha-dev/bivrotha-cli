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
    "reset-mfa": ["DELETE", "mfa"],
  },
  note:
    'update <userId> --data \'{"role":"admin"}\' changes the role; ' +
    "delete removes the member; create adds an existing user, invitations create invites by email\n  " +
    "sessions <userId> lists the member's live sessions and tokens (how each was opened, last " +
    "used, from where); revoke-sessions <userId> ends them all; reset-mfa <userId> clears their " +
    "authenticator and recovery codes after a lost phone (not for the break-glass owner of an org " +
    "that requires SSO); one session: bivrotha api DELETE /users/<userId>/sessions/<sessionId>",
};
