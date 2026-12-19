import { has, str } from "../args.ts";
import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 341;

/** --flag -> query parameter of GET /consent/subjects. */
const FLAGS: Record<string, string> = {
  "--purpose": "purpose",
  "--state": "state",
  "--notice-version": "noticeVersion",
  "--notice-version-not": "noticeVersionNot",
  "--verified": "verified",
  "--source": "source",
  "--changed-since": "changedSince",
  "--limit": "limit",
  "--cursor": "cursor",
};

export const resource: Resource = {
  name: "consent-subjects",
  path: "consent/subjects",
  verbs: ["list"],
  key: "subject",
  property: true,
  custom: {
    // the answer is {subjects, nextCursor}: shown as items, and --all follows the cursor
    list: async (c, a) => {
      const q: Record<string, string> = c.ctx.property ? { propertyId: c.ctx.property } : {};
      for (const [flag, param] of Object.entries(FLAGS)) {
        const v = str(a, flag);
        if (v !== undefined) q[param] = v;
      }
      const items: unknown[] = [];
      let cursor: string | undefined = q.cursor;
      do {
        const j = (await c.mgmt("GET", "consent/subjects", {
          query: cursor ? { ...q, cursor } : q,
        })) as { subjects?: unknown[]; nextCursor?: string | null };
        items.push(...(j.subjects ?? []));
        cursor = j.nextCursor ?? undefined;
      } while (has(a, "--all") && cursor);
      return { items, nextCursor: cursor ?? null };
    },
  },
  why: {
    get: "use consent-subject get <subject> for one person's receipts",
    create:
      "consent is recorded by the person (edge, preference centre) or by PUT /v1/consent/{subject}",
    update:
      "consent is recorded by the person (edge, preference centre) or by PUT /v1/consent/{subject}",
    delete: "consent is evidence; erase the subject through a rights request instead",
  },
  note: "list [--purpose p] [--state granted|denied|not_granted|any] [--notice-version v] [--notice-version-not v] [--verified true|false] [--source s] [--changed-since iso] [--limit n] [--cursor c] [--all]: people by consent state; the re-prompt list is --purpose advertising --state granted --notice-version-not v3",
};
