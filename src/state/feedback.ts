/** Designer feedback shared by the dashboard and the server (server/feedback.ts stores it). */
export const FEEDBACK_SOURCES = ['suggestion', 'gate', 'change'] as const;
export type FeedbackSource = (typeof FEEDBACK_SOURCES)[number];
export const FEEDBACK_STAGES = ['comp', 'color', 'shading', 'sketch', 'line_art', 'text', 'concept', 'final'] as const;
export type FeedbackStage = (typeof FEEDBACK_STAGES)[number];

export const STAGE_LABEL: Record<FeedbackStage, string> = {
  comp: 'Colour comp', color: 'Colour', shading: 'Shading', sketch: 'Sketch', line_art: 'Line art', text: 'Text', concept: 'Concept', final: 'Final',
};

export interface FeedbackView {
  id: string; at: number; skill: string; artworkType: string | null; stage: string | null; note: string; jobId: string | null; source: FeedbackSource; resolvedBy: string | null;
}
export interface ProposalView {
  id: string; skill: string; at: number; file: 'LESSONS.md' | 'SKILL.md'; before: string; after: string; reason: string; feedbackIds: string[]; dropped: number;
}
export interface HistoryView { ts: string; file: string; reason: string; existed: boolean }
export interface SkillOverviewView { skill: string; feedback: FeedbackView[]; proposal: ProposalView | null; history: HistoryView[]; lessons: string }
