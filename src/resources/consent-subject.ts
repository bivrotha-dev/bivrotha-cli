import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 340;

export const resource: Resource = {
  name: "consent-subject",
  aliases: ["consent-receipts"],
  path: "consent/subject",
  verbs: ["list", "get"],
  key: "subject",
  getQuery: true,
  why: {
    create:
      "receipts are written when the subject consents (edge or preference centre), never by hand",
    update: "receipts are immutable evidence; a new choice writes a new receipt",
    delete: "receipts are immutable evidence; erase the subject through a rights request instead",
  },
  note: "get <subject> (or list --subject <s>): granted purposes and every receipt, revoked ones included",
  flagQuery: { "--subject": "subject" },
};
