import type { Resource } from "./_types.ts";

/** Position in the resource list (help, completion); a new resource picks a free number. */
export const order = 1401;

export const resource: Resource = {
  name: "profile-journeys",
  aliases: ["person-journeys"],
  path: "profiles/journeys",
  verbs: ["list"],
  key: "path",
  flagQuery: { "--subject": "subject" },
  why: {
    get: "list --subject <subject> shows the person's whole journey history",
    create: "a person enters a journey by its entry rule or `bivrotha journeys enrol`",
    update: "enrolments change through `bivrotha journeys enrol|unenrol`",
    delete: "use `bivrotha journeys unenrol <id> --subject <subject>`",
  },
  note:
    "list --subject <subject>: every journey the person is in or was in, with each send and " +
    "suppression (reason code and detail), their test sends and the live journeys they are not in; " +
    "answers why a person did or did not get a message",
};
