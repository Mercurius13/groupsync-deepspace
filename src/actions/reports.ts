/**
 * group-report: the contribution report for one submitted group, for the
 * section's teachers and the department admin only. Students never get it,
 * including their own numbers (CLAUDE.md §2 Access rules).
 *
 * Cached in contribution_reports and reused while the log has no rows past
 * the cached cursor and nothing else the report depends on has changed.
 */

import type { ActionHandler } from 'deepspace/worker'
import type { Env } from '../../worker'
import { parseIdList } from '../lib/id-list'
import { parseFlagConfig, parseWeights, type Weights } from '../analysis/config'
import { computeReport, type LogRow, type Report } from '../analysis/report'
import { isReportFresh, reportInputsKey } from '../analysis/report-cache'
import {
  decisionRecordId,
  NOTE_MAX,
  parseDecision,
  type Decision,
  type DecisionVersion,
  type TeacherDecision,
} from '../lib/decisions'
import { parseJson, toFeedback, type FeedbackRow, type FlagFeedback } from './feedback-shared'
import { fromBase64 } from '../lib/base64'
import {
  FINALIZE_PHRASE,
  GROUP_FINALIZED,
  INVALID_DECISION,
  NOT_A_MEMBER,
  NOT_GROUP_STUDENT,
  NOT_SUBMITTED,
} from './org-errors'
import { fail, sectionAccess, text } from './org-shared'

type GroupRow = {
  assignmentId: string
  sectionId: string
  name: string
  memberIds?: string
  documentId?: string
  submittedAt?: number | null
  submittedMemberIds?: string
  finalizedAt?: number | null
}
type AssignmentRow = { dueAt: number; weights?: string; flagConfig?: string }
type ReportRow = {
  groupId: string
  documentId: string
  generatedAt: number
  logCursor: number
  inputsKey: string
  perStudent?: string
  flags?: string
  measures?: string
  integrity?: string
  instructorEdits?: string
}

type DecisionRow = Omit<TeacherDecision, 'flagIds' | 'decision' | 'history'> & {
  flagIds?: string
  decision?: string
  history?: string
}

export interface GroupReport extends Omit<Report, 'logCursor'> {
  groupName: string
  /** The teacher's recorded decisions, one per student at most. Never shown to students. */
  decisions: TeacherDecision[]
  /** Teachers' feedback on the flags, one per student at most. */
  feedback: FlagFeedback[]
  /** Grades finalised: the keystroke log is deleted and this report is frozen. */
  finalizedAt: number | null
  generatedAt: number
  logCursor: number
  weights: Weights
  /** True when served from the cache without recomputing. */
  cached: boolean
}

const PAGE = 1000

/** Every attribution-log row of a document, read from its room in pages. */
export async function readLog(env: Env, documentId: string, after = 0): Promise<LogRow[]> {
  const stub = env.YJS_ROOMS.get(env.YJS_ROOMS.idFromName(documentId))
  const rows: LogRow[] = []
  for (;;) {
    const res = await stub.fetch(new Request(`https://yjs-room/log?after=${after}&limit=${PAGE}`))
    if (!res.ok) throw new Error(`log read failed (${res.status})`)
    const page = (await res.json()) as { rows: (Omit<LogRow, 'update'> & { update: string })[]; nextAfter: number }
    for (const r of page.rows) rows.push({ ...r, update: fromBase64(r.update) })
    if (page.rows.length < PAGE) return rows
    after = page.nextAfter
  }
}

type StaffGroup =
  | {
      ok: true
      groupId: string
      group: GroupRow
      documentId: string
      submittedAt: number
      teacherIds?: string
      /** The members snapshotted at submission (current members for groups submitted before snapshots). */
      scoredMemberIds: string[]
      finalizedAt: number | null
    }
  | { ok: false; error: string }

/** A submitted group, for its section's teachers and the department admin only. */
export async function loadSubmittedGroup(
  env: Env,
  tools: Parameters<ActionHandler<Env>>[0]['tools'],
  userId: string,
  rawGroupId: unknown,
): Promise<StaffGroup> {
  const groupId = text(rawGroupId, 200)
  if (!groupId) return { ok: false, error: NOT_A_MEMBER }
  const group = await tools.get<GroupRow>('groups', groupId)
  if (!group.success) return { ok: false, error: NOT_A_MEMBER }
  const g = group.data.record.data
  const access = await sectionAccess(env, tools, userId, g.sectionId, ['teacher', 'admin'])
  if (!access.ok) return { ok: false, error: access.error }
  const submittedAt = typeof g.submittedAt === 'number' && g.submittedAt > 0 ? g.submittedAt : null
  if (!submittedAt || !g.documentId) return { ok: false, error: NOT_SUBMITTED }
  return {
    ok: true,
    groupId,
    group: g,
    documentId: g.documentId,
    submittedAt,
    teacherIds: access.section.teacherIds,
    scoredMemberIds: parseIdList(g.submittedMemberIds || g.memberIds),
    finalizedAt: typeof g.finalizedAt === 'number' && g.finalizedAt > 0 ? g.finalizedAt : null,
  }
}

async function decisionsOf(
  tools: Parameters<ActionHandler<Env>>[0]['tools'],
  groupId: string,
): Promise<TeacherDecision[]> {
  const res = await tools.query<DecisionRow>('teacher_decisions', { where: { groupId }, limit: 500 })
  if (!res.success) return []
  return res.data.records.map((r) => ({
    ...r.data,
    decision: parseDecision(r.data.decision),
    note: r.data.note ?? '',
    flagIds: parseIdList(r.data.flagIds),
    history: parseJson<DecisionVersion[]>(r.data.history, []),
  }))
}

export const groupReport: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const loaded = await loadSubmittedGroup(env, tools, userId, params.groupId)
  if (!loaded.ok) return fail(loaded.error)
  const { groupId, group: g, submittedAt } = loaded
  const documentId = loaded.documentId
  const decisions = await decisionsOf(tools, groupId)
  const fb = await tools.query<FeedbackRow>('flag_feedback', { where: { groupId }, limit: 500 })
  const feedback = fb.success ? fb.data.records.map((r) => toFeedback(r.data)) : []

  const assignment = await tools.get<AssignmentRow>('assignments', g.assignmentId)
  if (!assignment.success) return fail('Assignment not found')
  const a = assignment.data.record.data
  const createdAt = Date.parse(assignment.data.record.createdAt) || null
  const weights = parseWeights(a.weights)
  const flagConfig = parseFlagConfig(a.flagConfig)
  const memberIds = loaded.scoredMemberIds
  const instructorIds = [...parseIdList(loaded.teacherIds), env.OWNER_USER_ID].filter(Boolean)
  const inputsKey = reportInputsKey({
    memberIds,
    instructorIds,
    dueAt: a.dueAt,
    submittedAt,
    createdAt,
    weights,
    flagConfig,
  })

  const cached = await tools.get<ReportRow>('contribution_reports', groupId)
  const cachedRow = cached.success ? cached.data.record.data : null
  // Cheap staleness probe: is there any row past the cached cursor?
  // Finalised: the keystroke log is gone, so the report saved at finalisation is the final word.
  if (loaded.finalizedAt && !cachedRow) return fail('This group was finalised without a saved report')
  const newer = cachedRow && !loaded.finalizedAt ? await readLogProbe(env, documentId, cachedRow.logCursor) : !cachedRow
  if (cachedRow && (loaded.finalizedAt || (!newer && isReportFresh(cachedRow, cachedRow.logCursor, inputsKey)))) {
    const report: GroupReport = {
      groupName: g.name,
      decisions,
      feedback,
      finalizedAt: loaded.finalizedAt,
      generatedAt: cachedRow.generatedAt,
      logCursor: cachedRow.logCursor,
      weights,
      cached: true,
      scoredAt: submittedAt,
      perStudent: parseJson(cachedRow.perStudent, []),
      flags: parseJson(cachedRow.flags, []),
      measures: parseJson(cachedRow.measures, {}),
      integrity: parseJson(cachedRow.integrity, []),
      instructorEdits: parseJson(cachedRow.instructorEdits, []),
    }
    return { success: true, data: report }
  }

  let rows: LogRow[]
  try {
    rows = await readLog(env, documentId)
  } catch (err) {
    return fail(err instanceof Error ? err.message : 'Log read failed')
  }
  const computed = computeReport({
    rows,
    memberIds,
    instructorIds,
    dueAt: a.dueAt,
    submittedAt,
    createdAt,
    weights,
    flagConfig,
  })
  const generatedAt = Date.now()
  const saved = await tools.create<ReportRow>(
    'contribution_reports',
    {
      groupId,
      documentId,
      generatedAt,
      logCursor: computed.logCursor,
      inputsKey,
      perStudent: JSON.stringify(computed.perStudent),
      flags: JSON.stringify(computed.flags),
      measures: JSON.stringify(computed.measures),
      integrity: JSON.stringify(computed.integrity),
      instructorEdits: JSON.stringify(computed.instructorEdits),
    },
    groupId,
  )
  if (!saved.success) return saved
  const report: GroupReport = {
    ...computed,
    groupName: g.name,
    decisions,
    feedback,
    finalizedAt: loaded.finalizedAt,
    generatedAt,
    weights,
    cached: false,
  }
  return { success: true, data: report }
}

/** True when the log has at least one row after `cursor`. */
async function readLogProbe(env: Env, documentId: string, cursor: number): Promise<boolean> {
  const stub = env.YJS_ROOMS.get(env.YJS_ROOMS.idFromName(documentId))
  const res = await stub.fetch(new Request(`https://yjs-room/log?after=${cursor}&limit=1`))
  if (!res.ok) return true
  const page = (await res.json()) as { rows: unknown[] }
  return page.rows.length > 0
}

/**
 * decision-set: record (or change) the teacher's decision on one student of a
 * submitted group. Staff only. It stores the teacher's judgement and nothing
 * else: no score, flag, grade or notification changes.
 */
export const decisionSet: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const loaded = await loadSubmittedGroup(env, tools, userId, params.groupId)
  if (!loaded.ok) return fail(loaded.error)
  const studentId = text(params.studentId, 200)
  if (!studentId || !loaded.scoredMemberIds.includes(studentId)) return fail(NOT_GROUP_STUDENT)
  // decision: null clears the current decision (the cleared version stays in the history).
  const clearing = params.decision === null
  const decision: Decision | null = clearing ? null : parseDecision(params.decision)
  if (!clearing && !decision) return fail(INVALID_DECISION)
  const note = clearing ? '' : typeof params.note === 'string' ? params.note.trim().slice(0, NOTE_MAX) : ''

  const recordId = decisionRecordId(loaded.groupId, studentId)
  const previous = await tools.get<DecisionRow>('teacher_decisions', recordId)
  const prev = previous.success ? previous.data.record.data : null
  const history: DecisionVersion[] = prev
    ? [
        ...parseJson<DecisionVersion[]>(prev.history, []),
        {
          decision: parseDecision(prev.decision),
          note: prev.note ?? '',
          decidedBy: prev.decidedBy,
          decidedAt: prev.decidedAt,
        },
      ]
    : []
  if (clearing && !prev) return fail('There is no decision to clear')

  // The flags in front of the teacher: the latest computed report's, for this student.
  const cached = await tools.get<ReportRow>('contribution_reports', loaded.groupId)
  const flags = cached.success ? parseJson<{ id: string; userId: string }[]>(cached.data.record.data.flags, []) : []
  const flagIds = flags.filter((f) => f.userId === studentId).map((f) => f.id)

  const row: TeacherDecision = {
    groupId: loaded.groupId,
    studentId,
    decision,
    note,
    flagIds,
    history,
    decidedBy: userId,
    decidedAt: Date.now(),
  }
  const saved = await tools.create<DecisionRow>(
    'teacher_decisions',
    { ...row, decision: decision ?? '', flagIds: JSON.stringify(flagIds), history: JSON.stringify(history) },
    recordId,
  )
  if (!saved.success) return saved
  return { success: true, data: row }
}

/**
 * group-finalize — DANGER, irreversible. Staff only, submitted groups only.
 * Saves the report one last time, then deletes the group's keystroke log
 * (the replay and any recompute become impossible), locks the document
 * read-only for everyone, and blocks reopening and membership changes.
 * The document text, the frozen report, decisions and feedback stay.
 */
export const groupFinalize: ActionHandler<Env> = async (ctx) => {
  const { userId, params, tools, env } = ctx
  const loaded = await loadSubmittedGroup(env, tools, userId, params.groupId)
  if (!loaded.ok) return fail(loaded.error)
  if (loaded.finalizedAt) return fail(GROUP_FINALIZED)
  if (params.confirm !== FINALIZE_PHRASE) return fail(`Type ${FINALIZE_PHRASE} to confirm`)

  // 1. Make sure the saved report covers every edit up to now.
  const report = await groupReport(ctx)
  if (!report.success) return report
  // 2. Lock first, so no new keystrokes can arrive between the purge and the lock.
  const finalizedAt = Date.now()
  const locked = await tools.update('groups', loaded.groupId, { finalizedAt, finalizedBy: userId })
  if (!locked.success) return locked
  // 3. Delete the keystroke log in the document's room.
  const stub = env.YJS_ROOMS.get(env.YJS_ROOMS.idFromName(loaded.documentId))
  const res = await stub.fetch(new Request('https://yjs-room/log/purge', { method: 'POST' }))
  if (!res.ok) return fail('The keystroke log could not be deleted; the group is locked, try finalising again')
  const { deleted } = (await res.json()) as { deleted: number }
  return { success: true, data: { finalizedAt, deletedRows: deleted } }
}

export const reportActions: Record<string, ActionHandler<Env>> = {
  'group-report': groupReport,
  'decision-set': decisionSet,
  'group-finalize': groupFinalize,
}
