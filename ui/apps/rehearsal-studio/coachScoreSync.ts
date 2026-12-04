// Keeps the take report and the score in step (COACH-07): a finding picked in the report shows its
// bars on the score; a note picked on the score selects its finding and says what was sung. Depends
// on the ScoreAnnotator interface, not on the engraving library, so it is tested with a fake stage.

import type { ScoreAnnotator } from "../practice-coach/scoreAnnotator.ts";
import type { CoachReportView, FindingView } from "./coachView.ts";
import type { StudioFinding } from "./findings.ts";
import { noteReadout, type NoteAnnotation } from "./noteAnnotations.ts";

/** What the report side shows of the selection. */
export interface FindingSelectionUi {
  /** Marks the finding's rows as selected; null selects none. */
  selectFinding(id: string | null): void;
  /** "Bar 2 · beat 3 · expected B3 · sung +70 cents (…)"; null goes back to the cursor's readout. */
  showNoteReadout(text: string | null): void;
}

type ReportMarks = Pick<CoachReportView, "workItems" | "findings" | "marks">;

export class CoachScoreSync {
  private report: ReportMarks | undefined;

  constructor(
    private readonly stage: ScoreAnnotator,
    private readonly ui: FindingSelectionUi,
  ) {
    stage.onMarkSelected((id) => this.selectNote(id));
  }

  emphasizePart(partId: string | null): void {
    this.stage.emphasizePart(partId);
  }

  showReport(report: ReportMarks): void {
    this.report = report;
    this.stage.annotate(report.marks.notes, report.marks.shaded);
    this.stage.selectMark(null);
    this.stage.showBar(null);
    this.ui.selectFinding(null);
    this.ui.showNoteReadout(null);
  }

  selectFinding(id: string): void {
    const finding = this.findings().find((candidate) => candidate.id === id);
    if (finding === undefined) return;
    this.ui.selectFinding(finding.id);
    this.ui.showNoteReadout(null);
    this.stage.selectMark(null);
    this.stage.showBar([finding.barStart, finding.barEnd]);
  }

  /** A note picked on the score: its finding (Where to work first), its bar and what was sung. */
  selectNote(id: string): void {
    const mark = this.report?.marks.notes.find((candidate) => candidate.id === id);
    if (mark === undefined) return;
    this.ui.selectFinding(this.findingFor(mark)?.id ?? null);
    this.ui.showNoteReadout(noteReadout(mark));
    this.stage.showBar([mark.measure, mark.measure]);
    this.stage.selectMark(mark.id);
  }

  clear(): void {
    this.report = undefined;
    this.stage.clearMarks();
    this.ui.selectFinding(null);
    this.ui.showNoteReadout(null);
  }

  private findings(): StudioFinding[] {
    const views: FindingView[] = [...(this.report?.workItems ?? []), ...(this.report?.findings ?? [])];
    return views.map((view) => view.finding);
  }

  private findingFor(mark: NoteAnnotation): StudioFinding | undefined {
    return this.findings().find((finding) => finding.barStart <= mark.measure && mark.measure <= finding.barEnd);
  }
}
