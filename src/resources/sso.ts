import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1170;

export const resource: Resource = {
  name: "sso",
  aliases: ["single-sign-on"],
  path: "sso",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  update: "PUT-collection",
  orgBody: true,
  singleton: true,
  note:
    "the org's own identity provider (OIDC or SAML); list/get show it without the client secret, " +
    'update --data \'{"protocol":"oidc","issuer":"https://idp.example.com","clientId":"...",' +
    '"clientSecret":"...","emailDomains":["example.com"]}\' sets it; delete removes it. ' +
    "Require SSO for those domains with --data '{...,\"enforce\":true,\"breakGlassUserId\":" +
    '"<owner userId>"}\': the break-glass owner needs MFA on and can still sign in with a ' +
    "password; enforce needs one sign-in through the provider first (409 sso_not_verified) and " +
    "ends the other password sessions of those domains. enforce and breakGlassUserId left out " +
    "keep their saved values",
};
