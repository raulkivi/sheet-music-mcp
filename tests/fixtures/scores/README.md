# Shared SATB score fixtures

Twelve small four-part (soprano, alto, tenor, bass) scores used by the integration tests of the
servers. They are original material: every score is composed by `generate_scores.py` from simple
chord progressions, with no third-party scores or data. They are free to use under the repository
license.

Each score exists as compressed `.mxl` and plain `.musicxml`. Load them relative to the test file,
for example `Path(__file__).resolve().parents[2] / "tests" / "fixtures" / "scores"` from a server's
`tests/` folder. The folder is outside every package, so no wheel ships it.

| File stem | Key | Meter | Features |
|-----------|-----|-------|----------|
| `satb01_c_major_44` | C major | 4/4 | plain baseline |
| `satb02_g_major_44_dynamics` | G major | 4/4 | dynamics p, mf, f |
| `satb03_d_major_34_pickup` | D major | 3/4 | pickup measure |
| `satb04_f_major_44_lyrics_ties` | F major | 4/4 | soprano lyrics, ties across barlines |
| `satb05_bb_major_68_dotted_tempo` | B-flat major | 6/8 | tempo with dotted-quarter beat unit, dynamics |
| `satb06_eb_major_44_repeat_endings` | E-flat major | 4/4 | repeat with first and second endings |
| `satb07_a_major_34_accidentals` | A major | 3/4 | chromatic accidentals |
| `satb08_ab_major_44_transposing_tenor` | A-flat major | 4/4 | tenor in treble clef sounding an octave lower |
| `satb09_e_major_44_accidentals_ties` | E major | 4/4 | accidentals, ties, 16 measures, four dynamics |
| `satb10_d_minor_34_pickup_lyrics` | D minor | 3/4 | pickup, lyrics |
| `satb11_e_minor_68_pickup_repeat` | E minor | 6/8 | pickup, repeat with endings, dotted-quarter tempo |
| `satb12_c_minor_44_all_features` | C minor | 4/4 | lyrics, ties, accidentals, transposing tenor, repeat, dynamics |

## Regenerating

The output is deterministic. From a server folder that has music21 (for example
`musicxml-abc-mcp`):

```bash
VIRTUAL_ENV= .venv/bin/python ../tests/fixtures/scores/generate_scores.py
```

Commit the script and its output together.
