/** Types shared by the feedback and report actions (no imports from either, to avoid a cycle). */
import type { FlagRule } from '../analysis/report'

export function parseJson<T>(raw: string | undefined, fallback: T): T {
  try {
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

export interface FlagFeedback {
  groupId: string
  studentId: string
  verdicts: Partial<Record<FlagRule, 'useful' | 'false_alarm'>>
  missed: FlagRule[]
  decidedBy: string
  decidedAt: number
}

export type FeedbackRow = {
  groupId: string
  studentId: string
  sectionId: string
  assignmentId: string
  verdicts?: string
  missed?: string
  measures?: string
  flagConfig?: string
  decidedBy: string
  decidedAt: number
}

export function toFeedback(r: FeedbackRow): FlagFeedback {
  return {
    groupId: r.groupId,
    studentId: r.studentId,
    verdicts: parseJson(r.verdicts, {}),
    missed: parseJson(r.missed, []),
    decidedBy: r.decidedBy,
    decidedAt: r.decidedAt,
  }
}
