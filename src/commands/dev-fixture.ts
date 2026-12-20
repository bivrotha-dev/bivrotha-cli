import type { Fixtures } from "./dev-edge.ts";

// A recorded fixture (DX-96, `bivrotha events record`, GET /debug/fixture) as `bivrotha dev` reads
// it: the dev edge answers from its own `Fixtures` shape, so `fromRecorded` converts one into the
// other and `replayEnvelopes` turns the recorded events into what POST /v1/batch takes.

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

/** The file `events record` writes: `version` and `recordedAt` tell it from a fixtures file. */
export interface RecordedFixture {
  version: 1;
  recordedAt: string;
  subject: string;
  events: Obj[];
  profile: Obj | null;
  flags: Obj[];
  segments: string[];
  recommendations: { slot: string; items: unknown[] }[];
}

/** Whether a parsed fixtures file is a recorded fixture (it has `version` and `recordedAt`). */
export const isRecorded = (v: unknown): v is RecordedFixture =>
  isObj(v) && v.version === 1 && typeof v.recordedAt === "string" && Array.isArray(v.events);

/** What the dev edge's own profile document leaves to the edge to fill in. */
const EDGE_FIELDS = ["subject", "known", "profileId", "purpose", "access", "asOf", "consent"];

/**
 * The dev edge's fixtures for a recorded one: the profile under the subject (its audiences are the
 * recorded segments, so `GET /v1/segments/{id}/membership/{subject}` answers them), every flag as
 * the ruleset it was recorded as, and each slot's items under its name for `POST /v1/recommend`.
 */
export function fromRecorded(f: RecordedFixture): Fixtures {
  const out: Fixtures = {};
  if (f.profile) {
    const rest = Object.fromEntries(
      Object.entries(f.profile).filter(([k]) => !EDGE_FIELDS.includes(k) && k !== "segments"),
    );
    out.profiles = { [f.subject]: { ...rest, audiences: f.segments } };
  } else if (f.segments.length) out.profiles = { [f.subject]: { audiences: f.segments } };
  if (f.flags.length)
    out.flags = Object.fromEntries(f.flags.map((x) => [String(x.key), x] as const));
  if (f.recommendations.length)
    out.recommendations = Object.fromEntries(f.recommendations.map((r) => [r.slot, r.items]));
  return out;
}

/**
 * The recorded events as the envelopes the local edge takes, oldest first: the SDK's subject
 * (`anonymousId`, `accountId`) becomes the envelope's (`propertyIdScoped`, `accountId`), and an
 * event keeps the purposes it was recorded with, else analytics (an event with none is refused).
 */
export function replayEnvelopes(f: RecordedFixture): Obj[] {
  return f.events.map((e) => {
    const who = isObj(e.subject) ? e.subject : {};
    return {
      ...e,
      subject: {
        ...(typeof who.anonymousId === "string" ? { propertyIdScoped: who.anonymousId } : {}),
        ...(typeof who.accountId === "string" ? { accountId: who.accountId } : {}),
      },
      purposes: Array.isArray(e.purposes) && e.purposes.length ? e.purposes : ["analytics"],
    };
  });
}
