# pitch-mcp — Open Work

**Last changed:** 2026-12-21

Phase A and Phase B are complete. The simulated-singer grading defects, synth-to-pitch
round trip, offline alignment, audio-driven position tracking, and pushed-audio server path are
implemented and covered by tests. The 2026-12 remediation (PIT-1..PIT-15) is in
[remediation-plan.md](remediation-plan.md); its open P3 items are listed there. Their history remains in git and in
`docs/HANDOVER.md`.

## Release blockers

- [ ] Record the required real-microphone evidence before the next release.
  - Run the PM1/PM2 manual suite with `PITCH_MANUAL_EVIDENCE=1`.
  - Push the resulting `pitch-mic` git note from `tools/release-evidence`.
  - The publish workflow blocks `pitch-mcp/v*` without this evidence.

## Optional follow-up

- [x] Add browser AudioWorklet capture for the pushed-audio path (T1.6).
  - Capture 16 kHz mono PCM in roughly 100 ms chunks.
  - Add feature detection, a recording indicator, and permission/error states.
  - The server-side `start_monitoring(source="pushed")` and `push_audio_chunk` contract already exists.
- [ ] Replace the synthetic vocal fixture with a consent-cleared human recording if one becomes
  available. The current sine-tone fixture and the synth round trip remain useful deterministic tests.
- [ ] Drop the unused `dtaidistance` dependency (needs a lock update).
- [ ] Consider `content` trimming for UI clients (proposal P7) without changing `structuredContent`.

## Evidence and test locations

- `tests/test_manual.py`: stable PM1/PM2 manual checks
- `tests/test_round_trip.py`: synth-mcp → pitch-mcp integration
- `tests/test_simulated_singer.py`: deterministic grading faults
- `tools/release-evidence/README.md`: record and publish manual evidence
- `docs/HANDOVER.md`: implementation status and gotchas
