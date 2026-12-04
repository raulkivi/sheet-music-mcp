// The Coach's grading policy: every threshold that turns cents and note counts into a result, in
// one object that the view model takes as a parameter (Coach decisions Q2 and Q3, 2026-12-04).

export interface CoachPolicy {
  /** A note within this many cents of the written pitch is on pitch (inclusive), as in pitch-mcp. */
  readonly onPitchCents: number;
  /** From this many cents off, a note is nearer the neighboring semitone: "possibly wrong note". */
  readonly wrongNoteCents: number;
  /** A finding on fewer graded notes than this is tentative: neutral, never the main next step. */
  readonly minEvidenceNotes: number;
}

/**
 * The decided policy. Two notes is the smallest evidence that repeats itself: one note can be a
 * slide, a consonant or a detector slip, and pitch-mcp's highlights need a run of two notes too.
 */
export const COACH_POLICY: CoachPolicy = Object.freeze({
  onPitchCents: 25,
  wrongNoteCents: 50,
  minEvidenceNotes: 2,
});

export type PitchResult = "on_pitch" | "sharp" | "flat" | "wrong_note";

/** Grades a signed deviation in cents. */
export function classifyCents(cents: number, policy: CoachPolicy): PitchResult {
  const size = Math.abs(cents);
  if (size <= policy.onPitchCents) return "on_pitch";
  if (size >= policy.wrongNoteCents) return "wrong_note";
  return cents > 0 ? "sharp" : "flat";
}

/** True when a finding rests on fewer graded notes than the policy asks for. */
export function isTentative(notes: number, policy: CoachPolicy): boolean {
  return notes < policy.minEvidenceNotes;
}
