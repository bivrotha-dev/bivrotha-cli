import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 30;

export const resource: Resource = {
  name: "keys",
  aliases: ["key"],
  path: "keys",
  verbs: ["list", "get", "create", "update", "delete"],
  key: "path",
  getById: true,
  onOffFlags: { "--test-mode": "testMode" },
  update: "PATCH",
  property: true,
  actions: { rotate: ["POST", "rotate"], revoke: ["DELETE", ""] },
  actionFlags: { rotate: { "--overlap-hours": "overlapHours" } },
  note:
    "delete and revoke are the same call; rotate --overlap-hours <n> keeps the old key valid " +
    "for n hours (overlapHours, default 24, 0 = revoke now)\n  " +
    "scopes: full, ingest, read, read:features, read:recommend, read:segments, consent:write, " +
    "consent:read, identity:write, profiles:lookup, erase. erase is never implied (full does not " +
    "grant it) and takes eraseLimitPerHour (default 60), e.g. " +
    `create --property <id> --data '{"scopes":["consent:write","erase"],"eraseLimitPerHour":20}'\n  ` +
    "a key expires after 365 days unless --data sets expiresInDays (1 to 365); " +
    "--data '{\"expiresInDays\":null}' makes one that never expires, which an org with " +
    "maxKeyLifetimeDays refuses; `security-policy-report` lists the keys without expiry",
};
