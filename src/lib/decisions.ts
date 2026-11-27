/**
 * Teacher decisions on a student's contribution (CLAUDE.md §6). A decision is
 * the teacher's own record: it never changes a grade, a score or a flag, and
 * students never see it.
 */

export const DECISIONS = ['not_a_concern', 'needs_discussion', 'low_contribution_confirmed'] as const
export type Decision = (typeof DECISIONS)[number]

export const DECISION_LABEL: Record<Decision, string> = {
  not_a_concern: 'Not a concern',
  needs_discussion: 'Needs discussion',
  low_contribution_confirmed: 'Low contribution confirmed',
}

export const NOTE_MAX = 2000

/** One earlier version of a decision (null decision = it was cleared). */
export interface DecisionVersion {
  decision: Decision | null
  note: string
  decidedBy: string
  decidedAt: number
}

export interface TeacherDecision {
  groupId: string
  studentId: string
  /** null: no current decision (never set, or cleared). */
  decision: Decision | null
  note: string
  /** Every earlier version, oldest first. */
  history: DecisionVersion[]
  /** Flag ids on the report when the decision was recorded. */
  flagIds: string[]
  decidedBy: string
  decidedAt: number
}

export function parseDecision(value: unknown): Decision | null {
  return typeof value === 'string' && (DECISIONS as readonly string[]).includes(value) ? (value as Decision) : null
}

/** One decision per student per group. */
export function decisionRecordId(groupId: string, studentId: string): string {
  return `${groupId}__${studentId}`
}
