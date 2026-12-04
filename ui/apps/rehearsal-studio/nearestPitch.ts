// The pitch a singer was nearest to when a note was far off (COACH-18). Pure: a pitch name and a
// deviation in cents in, a pitch name out.

const SEMITONES: Readonly<Record<string, number>> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const FLAT_NAMES = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"];

/** Scientific pitch notation, "B3" or "F#4" (also "♯" and "♭"); middle C is C4. */
const PITCH = /^([A-Ga-g])([#♯b♭]?)(-?\d+)$/;

/**
 * The pitch nearest to `expected` shifted by `cents`, rounded to the nearest semitone (half a
 * semitone, 50 cents, rounds away from the written note). Null when the shift rounds to the
 * written pitch, or when the name or the cents cannot be read.
 *
 * Spelling follows the written note: a sharp or flat note keeps its accidental style; a natural
 * note gets sharps when the singer went up and flats when down.
 */
export function nearestPitch(expected: string, cents: number): string | null {
  const match = PITCH.exec(expected.trim());
  if (match === null || !Number.isFinite(cents)) return null;
  const [, letter, accidental, octave] = match;
  const shift = Math.sign(cents) * Math.round(Math.abs(cents) / 100);
  if (shift === 0) return null;
  const accidentalShift = accidental === "#" || accidental === "♯" ? 1 : accidental === "" ? 0 : -1;
  const written = (Number(octave) + 1) * 12 + SEMITONES[letter!.toUpperCase()]! + accidentalShift;
  const target = written + shift;
  const flats = accidentalShift < 0 || (accidentalShift === 0 && shift < 0);
  const names = flats ? FLAT_NAMES : SHARP_NAMES;
  return `${names[((target % 12) + 12) % 12]}${Math.floor(target / 12) - 1}`;
}

/** "sang about C4, expected B3"; null when the nearest pitch is the written one. */
export function nearestPitchPhrase(expected: string, cents: number): string | null {
  const nearest = nearestPitch(expected, cents);
  return nearest === null ? null : `sang about ${nearest}, expected ${expected}`;
}
