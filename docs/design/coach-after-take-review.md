# Rehearsal Studio Coach ("after a take"): design review and implementation plan

**Last changed:** 2026-12-04 · **Source:** https://github.com/raulkivi/sheet-music-mcp

| | |
|---|---|
| **Screen** | Rehearsal Studio › Coach tab, report state after Stop (desktop, 1360 px) |
| **Evidence** | Canvas capture taken 2026-12-04 of `main @ cdd8ed0` in the mock MCP host, studio-seeded fixtures: score *Ave verum current* (version 2), part Alto |
| **Code** | `ui/apps/rehearsal-studio/` (Studio shell), `ui/apps/practice-coach/` (shared Coach UI and report), `pitch-mcp/src/pitch_mcp/aligner.py` (take summary) |
| **Scope** | Desktop Coach. The phone Coach report (390 px) was reviewed against the view model for COACH-01, -02, -04 and -05 (section 9, Q7); the other tabs have not been reviewed yet. |
| **Status** | All tickets (COACH-01 to COACH-18) are done. Open follow-ups: group the tabs by stage; standalone Practice Coach wording (see COACH-18) |

---

## 1. Summary

The Coach screen tells a singer what went wrong in a take and what to do next. Its building
blocks are sound: a status pill, findings per bar, counts per result, an honest
**"Not sure (not graded)"** bucket, and actions tied to each finding.

The main problem is **trust**. On one screen, the deviation figures, the tempo and the bar
coverage contradict each other. The main finding (shown in red, with every call to action
attached to it) shows **"20% confidence"**, and that figure is really a count of graded
samples. Next, the findings appear only in the side panel and never on the score. Last, the
actions are repeated and compete with each other.

**Order of work:** fix the data first (P0), then put the findings on the score (P1), then
simplify the actions (P1), then the layout and copy (P2).

---

## 2. Ways of working

These follow [AGENTS.md](../../AGENTS.md) and [docs/conventions.md](../conventions.md).

- **Tests first.** Each ticket has a *Tests to write first* list. Write those tests, watch
  them fail on `cdd8ed0`, then implement until they pass. Use Vitest next to the module and
  Playwright in `ui/apps/rehearsal-studio/e2e/` for rendered behavior.
- **Logic out of the view.** Put calculation in pure functions (for example
  `rehearsal-studio/findings.ts`). Keep DOM classes (`StudioCoachUi`, `DomUi`) for rendering
  only.
- **One source of truth** for each value shown in more than one place (deviation, tempo,
  selected part).
- **Shared code warning.** `StudioCoachUi` extends `practice-coach/dom.ts` `DomUi`, and
  `practice-coach/index.html` has the same report sections. A change in `practice-coach/`
  also changes the standalone Practice Coach app. Each ticket says whether the fix belongs in
  the Studio override or in the shared code.
- **pitch-mcp changes** follow `pitch-mcp/AGENTS.md`. The engine must not import `mcp`, and
  changed behavior goes into `pitch-mcp/docs/requirements.md`.

---

## 3. Priority overview

| ID | Title | Priority | Area |
|---|---|---|---|
| COACH-01 | One clearly labeled deviation measure | P0 | pitch-mcp + UI domain |
| COACH-02 | One tempo source; "Slow to N %" names its base tempo | P0 | UI domain |
| COACH-03 | Show which bars were graded | P0 | UI domain |
| COACH-04 | The "confidence" figure is a sample count; low-evidence findings look tentative | P0 | UI domain |
| COACH-05 | Score title matches the selected score | P0 | Data binding |
| COACH-06 | Fix the missing separator in bar chips (bug) | P0 | CSS bug |
| COACH-07 | Mark findings on the score and highlight the active part | P1 | Score view |
| COACH-08 | Merge the repeated action groups | P1 | UI |
| COACH-09 | After a take, the main button is the next step | P1 | UI |
| COACH-10 | One place to pick the part | P1 | State |
| COACH-11 | One assistant entry point (Kratt / Claude / Show assistant) | P1 | Product + UI |
| COACH-12 | Layout and alignment of the "Where to work" row | P2 | Layout |
| COACH-13 | Balance the two columns | P2 | Layout |
| COACH-14 | Remove the repeated page title | P2 | Layout |
| COACH-15 | Consistent wording and number formats | P2 | Copy |
| COACH-16 | Replace developer wording in status and banners | P2 | Copy |
| COACH-17 | Tab bar: remove the Library tab, fix the spacing | P2 | Navigation |
| COACH-18 | Follow-ups from the Coach view model | P2 | UI domain + copy |

---

## 4. P0: trust and correctness

### COACH-01: One clearly labeled deviation measure

**Problem.** One take is described by three different numbers, and none of them says how it
was calculated.

| Where on screen | Shows | Computed by |
|---|---|---|
| Library sidebar, active score | `Alto · last take +25 cents` | `rehearsal-studio/findings.ts` `takeAverageCents()`: **signed** mean of bar averages, weighted by graded samples; rendered by `resume.ts` |
| Take summary | `Average deviation: 28 cents, over 2 bars.` | `pitch-mcp/src/pitch_mcp/aligner.py` (`avg_accuracy_cents`): mean of **absolute** cents per graded note; rendered by `practice-coach/dom.ts` `showReport()` |
| Accuracy by bar | `Bar 1 … (-1)`, `Bar 2 … (+51)` | per-bar `avgCents` (signed) |
| Where to work | `sharp in m.2 (+51 cents avg over 2 notes)` | pitch-mcp highlight text, `aligner.py` |
| Structured findings | `sharp +51 cents · 20% confidence` | `StudioFinding.deviationCents` |

Each number is correct for what it measures. The screen just never says which measure it is
showing, so the singer sees +25, 28 and +51 for the same take.

**Change.**
- Choose **one main take measure** (see section 9, Q1). We suggest the *mean absolute
  deviation in cents* that pitch-mcp already returns, because singers care about distance from
  the pitch. Show the direction separately ("tends sharp").
- The sidebar resume line and the take summary show the **same** measure. Either `resume.ts`
  reads the report's `avgCents`, or `takeAverageCents()` is renamed and documented as a
  direction indicator and is no longer labeled as the take's deviation.
- Per-bar and per-finding figures must say what they measure ("bar 2 average", "2 notes").
- Name the measure in the UI, at least in a tooltip ("average distance from the target pitch,
  graded notes only").

**Acceptance criteria.**
- [x] For a given take, the sidebar and the take summary show the same number with the same
      sign convention.
- [x] Every deviation figure on screen says whether it is per take, per bar or per note.
- [x] The take measure is defined in one place and every view that shows it reads from there.

> **Done** (Coach view model). `findings.ts` `takeMeasure()` is the share of graded notes on pitch
> (Q1), from pitch-mcp's per-note `notes` (FR-15). The take summary ("40 % of notes on pitch
> (2 of 5 graded notes within 25 cents)") and the library line ("last take 40 % on pitch",
> preferences schema v7; a v6 signed average is dropped) both read it. Per-bar and per-finding
> cents say "bar average" or "average … over bars 2–4" and carry a note count.

**Tests to write first.**
- `findings.test.ts` / `resume.test.ts`: for a take with bars of -1 and +51 cents, the resume
  line and the report summary show the same value (contract test over one fixture).
- The take measure returns `null` (not `0`) when no notes are graded, and leaves out
  "Not sure" and "No sound" notes. pitch-mcp already does this; add a UI-side test so the two
  stay aligned.

---

### COACH-02: One tempo source; "Slow to N %" names its base tempo

**Problem.** The card header says `60 bpm`, but the engraved score shows quarter = 90 and
quarter = 120. "Slow to 65 %" (`SLOW_TEMPO = 0.65` in `findings.ts`) doesn't say what it is
65 % of. `coach.ts` (about line 173) starts the session with `tempoBpm: undefined`, so the
header tempo comes from somewhere other than the score's tempo marks.

**Change.**
- The header shows the tempo actually used for the take, from the same source as playback.
- If the selected bars contain tempo changes, say so ("quarter 90 → 120"), or show the tempo
  of the selected bars.
- The slow action gives the resulting tempo: **"Slow to 65 % (quarter = 59)"**, or
  **"Practice at quarter = 59"**.

**Acceptance criteria.**
- [x] The header tempo and the score's tempo marks never contradict each other for the
      selected bar range.
- [x] The slow action's label and accessible name include the resulting bpm.

> **Done** (Coach view model). `tempoMarks.ts` reads the marked tempos; the Coach heading shows the
> tempo in force at the first practiced bar and names a change inside the range ("quarter = 90,
> then 120 from bar 3"). Per Q6 the slow action's label names its base ("Slow to 65 % of
> quarter = 90", from the tempo in force at the finding's first bar) and its accessible name adds
> the result ("… (quarter = 59)"). The Coach takes no tempo override, so none is shown; the
> Practice speed factor is labeled by `practiceTempo()`.

**Tests to write first.**
- An `effectiveTempo(score, barRange)` helper handles a single tempo, a tempo change inside the
  range, and a user override.
- `findingActions()` label and name contain the resulting bpm, rounded the same way as the
  Practice player.

---

### COACH-03: Show which bars were graded

**Problem.** The score has 4 bars. The summary says "over 2 bars" (`measures_covered`), and
"No sound" is 0. Nothing explains bars 3-4: the take may have been stopped early, or the bars
were outside the range.

**Change.**
- Add a coverage line: **"Graded bars 1-2 of 4 · take stopped at bar 3"** (or similar).
- Make ungraded bars look different on the score (see COACH-07).
- Notes that were never sung because the take stopped do **not** count as "No sound". They
  count as not reached.

**Acceptance criteria.**
- [x] The summary always says how many bars were graded out of how many.
- [x] A take stopped early is labeled as stopped early.

> **Done in the UI only.** pitch-mcp's live summary builds from polled frames, so notes never
> reached are absent rather than counted as `no_signal`; `takeCoverage.ts` derives not-reached bars
> from the session bar count and the per-bar summaries.

**Tests to write first.**
- A `takeCoverage()` helper for a full take, a take stopped early, and a take over a selected
  range ("All bars" vs a subset).
- If pitch-mcp currently counts not-reached notes as `no_signal`, add a failing pitch-mcp test
  first (engine-level, no `mcp` import).

---

### COACH-04: The "confidence" figure is a sample count; low-evidence findings look tentative

**Problem.** The only finding, `Alto, bar 2 · sharp +51 cents`, shows **20% confidence**, but
it still gets the red "Sharp" chip, the "Where to work" section and every call to action.

The figure comes from `findings.ts` `studioFindings()`:

```ts
confidence: bar.confidence ?? Math.min(1, (bar.gradedSamples ?? bar.samples) / 10),
```

With no adapter confidence, "confidence" is the number of graded samples divided by 10. Two
samples show as "20% confidence". Meanwhile `highlightFindings()` always sets `confidence: 1`.
So the label claims more than the data supports, and the same finding can show different
confidence depending on the path it came through.

Also, +51 cents is about half a semitone, so the singer may have sung a **wrong note** rather
than sung sharp.

**Change.**
- Don't call the sample-count proxy "confidence". Show the evidence directly ("based on 2
  notes"), or carry a real confidence from pitch-mcp (section 9, Q2).
- Add an evidence threshold. Below it, a finding:
  - goes into **"Not sure (not graded)"**, or is shown in a clearly tentative style (neutral
    color, "possibly sharp");
  - does **not** drive "Where to work" or the main next step.
- Add a **"Possibly wrong note"** result for large deviations (threshold in section 9, Q3), and
  name the nearest pitch ("sang about C4, expected B3").

**Acceptance criteria.**
- [x] No on-screen "confidence" figure is derived from sample count alone.
- [x] A finding below the threshold is never red and never becomes the main next step.
- [x] `studioFindings()` and `highlightFindings()` produce the same evidence value for the same
      bars.

> **Done** (Coach view model). Findings carry `evidence` ("based on 2 notes") instead of a
> confidence. `coachPolicy.ts` holds the thresholds in one injected object: on pitch within
> 25 cents, "possibly wrong note" from 50 cents (Q3), and an evidence minimum of **2 notes** (one
> note can be a slide, a consonant or a detector slip; pitch-mcp's highlights need two notes too).
> A finding below it reads "Possibly flat · … · based on 1 note, too few to be sure", is neutral
> with a dashed edge, comes after the actionable findings and never reaches "Where to work". The
> deviation is the median of each note's stable middle, computed in pitch-mcp (FR-15). Naming the
> nearest pitch of a wrong note is left to COACH-18.

**Tests to write first.**
- `findings.test.ts`: a bar with 2 graded samples and no adapter confidence is marked as
  low-evidence, and its rendered text has no "% confidence".
- Classification at each threshold boundary: on pitch, sharp, flat, possibly wrong note, not
  sure.
- "Where to work" is empty when every finding is below the threshold.

---

### COACH-05: Score title matches the selected score

**Problem.** The engraved title reads **"Practice SATB"**, the `<work-title>` in the fixture
`ui/test/fixtures/satb-4bars.musicxml`. The library and header say **"Ave verum current
(version 2)"**. In real use, the MusicXML title and the library name the user chose can also
differ.

**Change.** Decide which name wins (section 9, Q5). Either hide the engraved title in the
Studio (the page header already names the score), or show both clearly ("Ave verum current,
from *Practice SATB*").

**Acceptance criteria.**
- [x] The singer never sees two different names for the score without knowing why.

> **Done** (Coach view model). `scoreTitle.ts`: the Coach heading leads with the library name and
> adds "Printed title: Practice SATB" only when the MusicXML title (`movement-title`, else
> `work-title`) differs after normalizing case, whitespace and punctuation and is not a
> placeholder. Non-ASCII titles pass through unchanged (unit-tested with Estonian õ ä ö ü š ž).

**Tests to write first.**
- A Studio e2e check that the visible score name equals the selected library entry, or that
  the engraved title is hidden in the Studio.

---

### COACH-06: Fix the missing separator in bar chips (bug)

**Problem.** The chips read `Bar 1On pitch (-1)` and `Bar 2Sharp (+51)`.

**Cause.** `practice-coach/dom.ts` `showReport()` already renders two spans per chip. In
`rehearsal-studio/style.css`, the shared rule
`.coach-bars li, .coach-histogram li, .coach-highlights li, .coach-findings li` gives lists
`display: flex; gap: 10px`, but `.coach-heat li` is not in it. So the two spans render inline
with no gap. Screen readers may also read them as one word.

**Change.**
- Add `.coach-heat li` layout (flex with a gap, or a stacked label and value) in the Studio
  stylesheet.
- Add a separator that assistive technology can read (for example a visually hidden ", "), or
  build the accessible name from both parts.

**Acceptance criteria.**
- [x] There is a visible gap or separator between the bar label and the result.
- [x] The accessible text reads "Bar 1, On pitch, minus 1 cent" or similar, not "Bar 1On".

**Tests to write first.**
- Playwright (`rehearsal-studio/e2e/`): the label span and the result span of a heat cell
  don't touch (bounding boxes apart, or computed `gap` > 0).
- Vitest or Playwright accessibility check of the chip's accessible text.

---

## 5. P1: usefulness

### COACH-07: Mark findings on the score and highlight the active part

**Problem.** The score is the largest element on the screen, but it shows nothing about the
take. All four SATB staves look the same. Alto isn't highlighted, and bar 2 isn't marked. The
singer has to match "m.2" to the music by eye.

**Change.**
- **Highlight the active part** (Alto) and soften the other staves.
- **Color noteheads** by result: on pitch / sharp / flat / possibly wrong / not sure. Use a
  shape or symbol as well as color.
- Show a **cents label** above notes that were off.
- **Shade ungraded bars** (COACH-03).
- Clicking a finding in the side panel scrolls to its bar and highlights it, and clicking a
  marked note selects its finding.
- Keep the cursor readout (`Bar 2 · beat 3 · expected B3`) and add what was sung.

**Code pointers.** `practice-coach/scoreStage.ts` (score rendering in the Coach),
`rehearsal-studio/score.ts`.

**Acceptance criteria.**
- [x] Every graded note's result is visible on the score without opening the side panel.
- [x] Results can be told apart without color (WCAG 1.4.1).
- [x] The finding and the score stay in sync both ways.

> **Done** (Coach score marks). `noteAnnotations.ts` is pure: one mark per note of pitch-mcp's
> `notes` that was heard (on pitch, sharp, flat, possibly wrong note by `coachPolicy.ts`, so a
> note at 50 cents is a possibly wrong note exactly as its bar is; "not sure" for an ungraded
> note; none for a note never heard), placed on the sounding note of the part (`partLayout()`),
> with accessible text ("Bar 2 beat 3: possibly wrong note, +70 cents"). `ScoreAnnotator`
> (`practice-coach/scoreAnnotator.ts`) is the interface; `ScoreStage` implements it and redraws
> the marks over every page it shows, and `coachScoreSync.ts` depends only on it (tested with a
> fake stage). The Studio's `coachScoreDom.ts` draws inside the page SVG from its own attributes,
> so the WASM and the server pages both get the marks: the selected part gold and the others
> softened (the Practice helpers), a shape per result (check, up and down triangles, cross, "?"
> diamond) plus color, cents above off notes, the worst result's color on the notehead, bars with
> nothing graded shaded. Picking a finding (title link or row, in Where to work or Details) rings
> its bars and scrolls there; picking a marked note selects its finding and the readout adds what
> was sung ("… expected B3 · sung +70 cents (possibly wrong note)"). A "Marked notes" list under
> the score is the keyboard and screen-reader equivalent; a page without Verovio markup keeps only
> the list. The standalone Practice Coach is unchanged. On a phone the whole score is small, so
> marks are sized up to twice the staff space and labels step up rather than overlap; the score's
> engraving does not follow the dark theme (it did not before either).

**Tests to write first.**
- A pure `noteAnnotations(report, score)` returns one annotation per graded note (result,
  cents, position) and none for ungraded notes.
- With a fake score stage, selecting a finding asks the stage to show that bar.

> **SOLID note:** put annotation behind a small interface (for example `ScoreAnnotator`) that
> the score stage implements. The logic stays testable without the engraving library.

---

### COACH-08: Merge the repeated action groups

**Problem.** `Loop this bar` / `Slow to 65 %` / `Ask Kratt` appear twice: under **Where to
work** (`coachUi.ts`, the code that adds actions to each "Where to work" row) and under
**Structured findings** (`rehearsal-studio/index.html` `<h5>Structured findings</h5>`,
rendered from `coach.ts`).

**Change.**
- Keep **one** set of actions **per finding**, on the finding itself.
- Make "Where to work" a short ranked list of findings, each with its actions. Remove
  "Structured findings" as a separate section, or keep it as a collapsed "Details"
  (evidence, raw values) with no buttons.

**Acceptance criteria.**
- [x] Each action appears once per finding.
- [x] Findings are ranked by an agreed rule (for example size × evidence).

**Tests to write first.**
- Playwright: after a take with one finding, there is exactly one "Loop bar 2" button
  (match by accessible name).
- A ranking test for the "Where to work" ordering with several findings.

> **Done** (Coach actions). "Where to work" is the short ranked list of findings, each with Loop,
> Slow and Ask Kratt once; "Structured findings" is now a collapsed "Details" with every finding's
> evidence and raw values and no buttons. `findings.ts` `rankFindings()` ranks by |deviation in
> cents| x evidence notes, the earlier bar first on a tie, tentative findings last; `whereToWork()`
> keeps only actionable findings (a tentative finding gets no actions, as COACH-04 decided), lets a
> pitch-mcp multi-bar run stand for the single bars inside it, and shows at most 3
> (`WHERE_TO_WORK_LIMIT`). Titles say "bars 2–4" for a range. Specs: `e2e/coach-actions.spec.ts`
> and the updated finding specs.

---

### COACH-09: After a take, the main button is the next step

**Problem.** In the report state, `StudioCoachUi.showMode("report")` enables `coach-start`
again, so the only filled blue button is **Start listening**. The most useful next step is to
work on the main finding.

**Change.**
- After a take with an actionable finding, the main action is **"Loop bar 2 at quarter =
  59"** (from the top finding). **"Try again"** becomes a secondary button.
- When there is no actionable finding (all on pitch, or all below the threshold), the main
  action is **"Try again"** or **"Next section"**.

**Acceptance criteria.**
- [x] Exactly one main (filled) button in each state.
- [x] After a take, the main action comes from the top finding when there is one.

**Tests to write first.**
- A pure `primaryAction(mode, findings)` for idle, listening, report with a finding, and
  report with no finding.
- Playwright: in the report state, the filled button's name matches `primaryAction()`.

> **Done** (Coach actions). `primaryAction.ts` is pure: `primaryAction(mode, findings)` names
> "Start listening" (idle), "Stop and see summary" (listening), the top actionable finding's loop
> ("Loop bar 2"; the same wording as its row) or "Try again" (report, nothing actionable).
> `StudioCoachUi` only moves the `primary` class to the named button; the loop stays a plain loop
> (the slow-down, with its "quarter = 59", is its own button). In Studio the toolbar's start button
> reads "Try again" in the report state, because Practice again is not offered there. The standalone
> Practice Coach is unchanged.

---

### COACH-10: One place to pick the part

**Problem.** There are two part pickers: one in the page header (`Alto`, next to `All bars`)
and one in the Coach control row (`Part: Alto`). They can end up showing different values.

**Change.** Keep **one** picker. We suggest the header, because it applies to every tab. In
the control row, show the part as read-only text or remove it.

**Acceptance criteria.**
- [x] The selected part has one store, and every display of it reads from that store.

> **Done** (implemented by setup6). The Coach's `<select id="coach-part">` is now read-only text
> (`#coach-part`, `coachPartText()` in `contextBar.ts`) set from the same `contextBarView` that
> fills the header select; changing the header part updates it. A Playwright test checks that the
> Coach panel holds no `select`. The Practice tab's "My part" and the View tab's Part selects are
> outside this ticket and still write the same store.

**Tests to write first.**
- `studio.test.ts`: changing the part in the header updates the Coach card, and the Coach has
  no second control that can hold a different value.

---

### COACH-11: One assistant entry point

**Problem.** There are three ways to get help, with two different assistant names:
- **Ask Kratt** on each finding (`krattPrompt.ts`);
- **Ask Claude for tips** at the end of the report, from the shared Practice Coach report
  (`practice-coach/tips.ts`, `el.tips` in `dom.ts`);
- **Show assistant** in the app header.

**Change (needs section 9, Q4).**
- Use **one** name, and give each context **one** entry point. For example, "Ask Kratt" on a
  finding opens the assistant with that finding loaded, and "Show assistant" in the header
  opens it with no context.
- Hide **Ask Claude for tips** in the Studio. This is a Studio override. Keep it in the
  standalone Practice Coach, where it is the only assistant action.

**Acceptance criteria.**
- [x] In the Studio: at most one assistant action per finding, plus the one in the header.
- [x] Opening the assistant from a finding passes `{score, version, part, bars, finding}`.

> **Done** (implemented by setup6). `TipsHandler.ask` is optional in `practice-coach/coach.ts`;
> the Studio's handler keeps only `stopped`, so its report shows no "Ask Claude for tips" and the
> standalone Practice Coach is unchanged. The finding's "Ask Kratt" fills the composer with
> `krattPrompt()` (bars and deviation in the text); on send the shell adds the score, its
> version, the part and the bars (`assistantContextVersion()`), so no separate payload exists.

**Tests to write first.**
- `krattPrompt.test.ts`: the prompt includes the finding's bars and deviation.
- Playwright: no "Ask Claude for tips" button in the Studio report state. The standalone
  Practice Coach e2e still finds it.

---

## 6. Where the logic should live (SOLID)

This maps the changes onto the existing modules instead of adding new layers.

| Responsibility | Module | Tickets |
|---|---|---|
| Take measure, coverage, classification, evidence, ranking | `rehearsal-studio/findings.ts` (pure, already holds `studioFindings`, `takeAverageCents`, `findingActions`) | 01, 03, 04, 08 |
| Tempo for a bar range and slowed tempo | New pure helper next to `findings.ts`, or in `ui/packages/kit` if Practice uses it too | 02 |
| Main next action | Pure `primaryAction()` in `rehearsal-studio/`, rendered by `StudioCoachUi` | 09 |
| Score annotation | Interface implemented by `practice-coach/scoreStage.ts`; pure `noteAnnotations()` | 07 |
| Studio-only rendering differences | `StudioCoachUi` overrides, not edits to shared `DomUi` | 08, 11, 12-14 |
| Shared report text and formats | `practice-coach/dom.ts`, changed only when the standalone Coach should change too | 06, 15 |
| Take summary from audio | `pitch-mcp/src/pitch_mcp/aligner.py` (engine, no `mcp` import) | 01, 03 |

- **Single responsibility:** calculation (`findings.ts`), formatting and rendering (`DomUi`,
  `StudioCoachUi`) and audio analysis (pitch-mcp) stay separate.
- **Open/closed:** a new result type ("possibly wrong note") is added to classification and to
  `statusView()`, with no other view logic to change.
- **Dependency inversion:** the Coach depends on a score annotation interface, not on the
  engraving library.
- **Single source of truth:** the score, version, part and tempo come from the Studio model
  (`model.ts`), not from separate copies (COACH-10).

---

## 7. P2: layout and polish

### COACH-12: Layout and alignment of the "Where to work" row
- **Now:** the finding text is squeezed into a narrow left column and wraps over 3 lines, with
  empty space above it. The three buttons are stacked vertically on the right.
- **Change:** one finding per row: the text first and top-aligned, then the actions inline
  below or beside it. This follows from COACH-08.
- **Also:** the **Microphone** label sits higher than its radio buttons. Align them on one
  baseline. Move the **Stopped** pill next to the start and stop controls.

> **Done** (Coach layout). Already solved by COACH-08 and the Q7 review: the text comes first and
> the actions wrap below it. New: the Microphone group is a `radiogroup` (a `fieldset` legend
> cannot join a flex row) so label and radios share one line, and the status pill moved from the
> header into the session toolbar after Stop. Test: `e2e/coach-layout.spec.ts`.

### COACH-13: Balance the two columns
- **Now:** the score column ends around 1,120 px, but the summary panel runs to about
  1,780 px. Actions fall below the fold, and there is a large empty area under the score.
- **Change:** once COACH-08 removes the repeats, the panel gets shorter. Put coverage, result
  counts and the top finding at the top, and the detail below. Consider making the summary
  panel sticky while the score scrolls.
- **Check:** "Notes by result" renders `.track` / `.fill` bars in `histogramRows()`, but no
  bars are visible in the capture. Confirm they are styled in the Studio stylesheet.

> **Done** (Coach layout). Order: coverage, share on pitch, Where to work, bars, notes by result,
> Details. At 1360 x 800 the coverage, the share and the top finding with its Loop button show
> without scrolling; the panel is about 826 px, was about 935 px. The bars were unstyled: the
> Studio stylesheet only had the standalone app's `.histogram .track`; `.coach-histogram` now
> draws them. Not done: a sticky panel. The score column is the shorter one, so sticking has
> nothing to follow, and a capped sticky panel would add a nested scroll. The column stays
> 360 px wide so the score keeps its size.

### COACH-14: Remove the repeated page title
- **Now:** the page header says **Coach** ("Capture a take and inspect position and pitch
  findings"), and the card below it says **Coach a take**.
- **Change:** keep one title. Use the card header for take details:
  `Alto · 4 bars · quarter 90 → 120 · Stopped`.

> **Done** (Coach layout). The "Coach a take" heading is gone; the page header "Coach" is the one
> title. The card header is the view model's heading: library name, printed title, then
> `Alto · 4 bars · quarter = 90, then 120 from bar 3` (`coachHeaderView`, no second format).
> "Stopped" is not repeated in that line: the pill beside the controls shows it (COACH-12).

### COACH-15: Consistent wording and number formats
| Now | Change to |
|---|---|
| `m.2` (pitch-mcp highlight text) and `bar 2` (UI) | `bar 2` everywhere |
| `20% confidence` (`coach.ts`, `coachUi.ts`) vs `65 %` / `80 %` elsewhere | The codebase writes `N %` (`resume.ts`, `findingActions()`). Change the confidence text to match, or remove it (COACH-04). |
| `(-1)` with a hyphen (`practice-coach/dom.ts`) vs `−12` with a minus sign (`resume.ts`) | One signed-number formatter, used everywhere |
| `Accuracy by bar` / `Notes by result` / `Alto, bar 2` in different heading styles | One heading level for panel sections |
| `cents` with no explanation | Tooltip: "100 cents = one semitone" |

> **Done** (Coach wording). Already solved before this ticket: the `20% confidence` text (gone with
> COACH-04; the Studio shows evidence counts) and the hyphen/minus split inside the Studio (COACH-07
> and the view model already used U+2212). Changed: `ui/packages/kit/src/format.ts` holds
> `formatPercent` ("65 %"), `formatSignedNumber` ("+12", "−12", "0") and `formatSignedCents`
> ("+51 cents", "−1 cent"); resume line, take summary, tempo labels, proposal and Kratt texts,
> zoom and similarity labels, finding rows, score cents labels and the standalone Practice Coach
> (meter text, bar heat) all call them. Standalone Practice Coach now shows the minus sign too
> ("Flat (−1 cent)", was "(-1)"). The summary's sections share `.coach-section-title` (three h5
> headings and the Details summary); finding titles are bold row labels in both lists. A "?" button
> beside the coverage line ("What are cents?", `aria-expanded`) opens "100 cents = one semitone".
> Developer wording in singer-visible Studio text is reworded ("Studio is not connected. Open Setup
> for details.", "Connecting to Studio…", Setup and workspace blurbs, score and edit notices).
> Left for COACH-18 (done there): pitch-mcp's highlight prose ("sharp on G3 in m.3–4 (+33 cents avg)")
> in Where to work when no part is chosen; the standalone histogram. The standalone Practice
> Coach keeps the prose in its highlights and its "Average deviation" line.

### COACH-16: Replace developer wording in status and banners
- `6 servers ready. No workflow operation has run.` is developer wording, shown in a **yellow
  warning** style even though nothing is wrong. Show nothing when everything is fine, use a
  neutral or green "Ready", and keep server detail in Setup.
- `Preference persistence is unavailable in this host. Studio changes last only for this
  page.` is correct for hosts without persistence. Reword it for singers ("Your settings won't
  be saved after you close this page") and allow dismissing it. Check
  `e2e/honest-status.spec.ts` first, because those tests pin the honest-status wording.

> **Done** (implemented by setup6). `status.ts` `connectionStatus(last)` returns text and tone for
> the header (`#connection-status`, `data-tone`): "Ready" (green) when nothing has run, the
> operation sentence without a server count ("Export ready: PDF."; green), warning for recognition
> with warnings, error for failed exports and comparisons; "Some Studio features are unavailable.
> Open Setup for details." (warning) and "Studio is not connected. Open Setup for details."
> (error); neutral while connecting. The persistence banner reads "Your settings won't be saved
> after you close this page." and has a "Dismiss the settings notice" button (dismissal lasts for
> the page session).

### COACH-17: Tab bar
- The **Library** tab repeats the left sidebar. Remove one of them as navigation.
- The spacing between tabs is uneven: the gap around **Edit** looks wider. Use the same spacing
  throughout.
- Ten tabs is a lot. As a follow-up, consider grouping them by stage (Prepare: Import, Review,
  Edit · Rehearse: View, Practice, Coach, Compare · Share: Export).

> **Done** (tab bar). The Library tab and its panel are gone; the left rail (above 1100 px) and the
> Scores dropdown (below) are the one library navigation, each with its own **Add scores** button.
> A new Studio with no score lands on Practice, with the empty rail or dropdown and its Add scores
> button beside it; a stored or requested `library` workflow opens Practice (`shownWorkflow`).
> The uneven gap came from `min-width: 70px` on the tabs: short labels like Edit got a wider box
> with centered text, so the visible gap around them grew. The minimum is removed. Grouping the
> tabs by stage stays a follow-up (not done).

### COACH-18: Follow-ups from the Coach view model
Found while landing COACH-01, -02, -04 and -05; none needs a phone redesign.
- **"Where to work" is server prose.** pitch-mcp's highlight text ("sharp in m.2 (+51 cents avg
  over 2 notes)") says "sharp" where the finding for the same bar says "Possibly wrong note", and
  "m.2" where the UI says "bar 2". Build the row text from the view model (with COACH-15).
- **Name the nearest pitch** of a possibly wrong note ("sang about C4, expected B3"), from the
  note's `expected` and `cents` in pitch-mcp's `notes`.
- **Two percentages in the library line.** "Alto · 80 % · last take 40 % on pitch": label the
  first one as the practice speed.
- **Standalone Practice Coach histogram.** Its "Notes by result" still counts live frames (the
  Studio now counts notes); move it to `notes` when the standalone Coach adopts the view model.

> **Done** (COACH-18, all four bullets plus the CI headroom item left by COACH-15).
> - **Where to work without server prose.** The rows are built by the view model from the
>   structured highlight runs (`runFinding()`, `findingDetail()` in `findings.ts`). With a part
>   chosen they already were; without one, `unattributed` is now a list of rows
>   `{title, detail, tone}` ("Bars 3–4" / "Flat on G3 · average −33 cents over bars 3–4 · based on
>   3 notes"): "Possibly wrong note" at 50 cents or more, "bar N" / "bars N–M", kit formatters.
>   The pitch name came only from pitch-mcp's prose, so pitch-mcp changed, backward compatibly:
>   each highlight now carries `pitch` (the expected pitch when every note of the run has the
>   same one, else `null`; FR-11, `test_highlights.py` first). A highlight the UI cannot read as
>   a run (an older server) keeps the server's words. The standalone Practice Coach highlights
>   stay server prose: it has no findings vocabulary or policy, so switching would mean copying
>   the Studio's rules; its e2e is unchanged and green.
> - **Nearest pitch.** `nearestPitch.ts` (pure, tested at 49, 50 and 51 cents and across the
>   B3/C4 boundary) shifts the written pitch by the cents rounded to the nearest semitone and
>   spells it like the written note (sharps after a sharp or an upward shift, flats after a flat
>   or a downward one). A possibly wrong note says "sang about C4, expected B3" in its finding
>   (the bar's furthest note, or a one-pitch run's average) and "sung +70 cents, about C4" in the
>   marked-note readout.
> - **Library line.** "Alto · speed 80 % · last take 40 % on pitch" in the rail and the Scores
>   dropdown (`resume.ts`).
> - **Standalone histogram.** `practice-coach/histogram.ts` counts the summary's `notes` (the
>   Studio uses the same function) and falls back to the frame counts for a server without
>   `notes`; the tips text reads the same counts. The standalone "Average deviation" line stays:
>   it is the mean absolute cents over graded notes, a different measure from the Studio's share
>   on pitch, and it already says "Average deviation".
> - **CI headroom.** The "summary panel under 850 px" guard measured about 845 px; it is now
>   900 px, still below the 935 px of the old layout, so a regression still fails and font
>   metrics on CI cannot.

---

## 8. What already works (keep)

- **"Not sure (not graded)"** and **"No sound"** results are honest and unusual. Keep them, and
  extend them with COACH-03 and COACH-04.
- Findings come with **concrete next actions** (loop, slow down, ask).
- The **microphone source** choice is explicit.
- The **status pill** (Stopped) is clear.
- Buttons are styled consistently, and most labels are plain language.

---

## 9. Open questions (product and design)

1. **Main take measure:** mean absolute cents (what pitch-mcp returns now; suggested), signed
   mean, or percentage of notes on pitch?
2. **Evidence:** should pitch-mcp return a real per-bar confidence, or does the UI show sample
   counts ("based on 2 notes")? What minimum makes a finding actionable?
3. **Wrong-note threshold:** at what absolute cents value does "sharp" or "flat" become
   "possibly wrong note"?
4. **Kratt vs Claude:** are they the same assistant? Which name do singers see in the Studio?
5. **Score name:** library name, MusicXML `<work-title>`, or both?
6. **Tempo shown:** the score's marked tempo, the practice tempo the user set, or both?
7. **Phone Coach:** review `Phone: Coach, after a take` before implementation, so both layouts
   change together?

### Decisions (2026-12-04)

| Q | Decision | Affects |
|---|---|---|
| 1 | The take summary leads with the **percentage of notes on pitch**. Cents move to per-bar and per-finding details, each labeled with what it measures. | COACH-01, COACH-15 |
| 2 | The UI shows the **sample count** ("based on 2 notes"); no pitch-mcp confidence change. Findings below the minimum look tentative. The minimum is still to be set in COACH-04. | COACH-04 |
| 4 | **Kratt only.** One assistant named Kratt in the Studio; "Ask Claude for tips" is removed or folded into Ask Kratt. | COACH-11 |
| 3 | **50 cents.** A note whose deviation is **at least 50 cents** is "possibly wrong note": it is closer to the neighboring semitone than to the target. Pure-interval tuning (a pure major third is about 14 cents below equal temperament) stays well under it. The deviation is the **median pitch of the note's stable middle**: skip the onset (scoops) and average across vibrato, not raw frames. The threshold lives in a policy object next to the evidence minimum, not in the classifier. Tests at 49, 50 and 51 cents. | COACH-04 |
| 5 | **Both, library name first.** The library name is the main title. The MusicXML title (`movement-title`, falling back to `work-title`) is a subtitle only when it adds something: hide it when it matches after normalizing case, whitespace and punctuation, and hide placeholders such as "Untitled score" or "Title". Non-ASCII titles (for example Estonian "Mu isamaa armas" with õ, ä, ö, ü, š, ž) pass through import and display unchanged. | COACH-05 |
| 6 | **Both tempos:** the practice tempo, labeled with the marked tempo it is based on (for example "65 % of quarter = 90"). | COACH-02 |
| 7 | **Review the phone Coach first.** Order: (1) one tested Coach view model for the measure, evidence label, tempo label and title, which both layouts read; (2) review the phone layout against that view model's real output, including the longest strings and the 90 to 120 tempo change; (3) land desktop and phone in the same change. If the phone needs a real redesign, split that off instead of holding these fixes back. | COACH-01, 02, 04, 05 |

The Studio's copy is English only today; the long Estonian strings matter for score titles now and
for a later localization.

**Q7 phone review (2026-12-04).** `rehearsal-studio/coachView.ts` is the one view model; desktop
and phone render it. Captured after a take at 1360 and 390 px in the mock host (steady and wide
takes, plus a long Estonian library name and printed title): no sideways scroll, the tempo line
"Alto · 4 bars · quarter = 90, then 120 from bar 3" wraps onto two lines on the phone, heat chips
stay two per row, finding actions wrap below their text with 40 px targets. The "Where to work"
row squeezed its text beside the longer slow-down label, so its actions now wrap below the text
on both widths (part of COACH-12). No phone redesign was needed; the remaining items are in
COACH-13 (panel length) and COACH-18.

---

## 10. Definition of done (for every ticket)

- [ ] The tests listed in the ticket were written first and failed on `cdd8ed0`.
- [ ] From `ui/`: `npm run typecheck`, `npm test`, `npm run build` and `npm run test:e2e` pass.
      For pitch-mcp changes: `VIRTUAL_ENV= .venv/bin/pytest tests/ -v` from `pitch-mcp/`.
- [ ] No calculation was added to `DomUi` or `StudioCoachUi` that belongs in `findings.ts` or
      pitch-mcp.
- [ ] Standalone Practice Coach behavior is unchanged, unless the ticket says otherwise.
- [ ] The Coach screen has been captured again at 1360 px and placed next to the original on
      the design canvas.
- [ ] Accessibility: results can be told apart without color, controls work with the keyboard,
      and text contrast is at least 4.5:1.
- [ ] The affected docs have been updated, as listed in AGENTS.md under "When work is complete".
