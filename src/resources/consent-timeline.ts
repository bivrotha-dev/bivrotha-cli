import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1411;

export const resource: Resource = {
  name: "consent-timeline",
  aliases: ["subject-timeline"],
  path: "consent/subject/timeline",
  verbs: ["list", "get"],
  key: "subject",
  getQuery: true,
  flagQuery: {
    "--subject": "subject",
    "--since": "since",
    "--until": "until",
    "--limit": "limit",
    "--cursor": "cursor",
    "--format": "format",
  },
  why: {
    create: "the timeline is read from what is stored; it is never written by hand",
    update: "the timeline is read from what is stored; it is never written by hand",
    delete: "erase the subject through a rights request instead",
  },
  note:
    "get <subject>: the signed timeline of one person (receipts, consent changes, opt-outs, policy " +
    "changes, rights requests, exports, disclosures); --since/--until narrow it, --limit and " +
    "--cursor page it, --format ndjson streams it; verify it with the keys at " +
    "/.well-known/bivrotha-evidence-keys.json; each read is audited as consent.timeline_export",
};
