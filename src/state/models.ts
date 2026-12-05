/** Roles of the `claude -p` runs and their dashboard labels (shared by the server and the dashboard). */
export const ROLES = ['creator', 'preview', 'concept', 'verifier', 'finalReview', 'drafter', 'refiner'] as const;
export type Role = (typeof ROLES)[number];
export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];
export interface RoleModel { model: string; effort: Effort; maxTurns: number }
export type Models = Record<Role, RoleModel>;
/** The model aliases the CLI takes (a full claude-… name can also be typed into models.json). */
export const MODEL_ALIASES = ['opus', 'sonnet', 'haiku', 'fable', 'opusplan'] as const;

export const ROLE_LABEL: Record<Role, string> = {
  creator: 'Drawing agent', preview: 'Vector preview (thumbnails)', concept: 'Final concept (from the picked thumbnail)', verifier: 'Stage verifier', finalReview: 'Final art review', drafter: 'Planner and skill drafter', refiner: 'Brief refiner',
};

export interface UsageTotals { runs: number; failed: number; input: number; output: number; cacheRead: number; cacheWrite: number; turns: number; durationMs: number }
export interface UsageSummary {
  runs: number; total: UsageTotals; cacheHitRate: number | null;
  byRole: Partial<Record<Role, UsageTotals>>; byJob: Record<string, UsageTotals>;
}
