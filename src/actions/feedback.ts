/**
 * Teachers improving the analysis (staff only, never students):
 *
 * - assignment-settings-get / -set: the weights and flag thresholds of one
 *   assignment. Changing them makes cached reports recompute (inputsKey).
 * - flag-feedback-set: per student in a submitted group, mark each flag
 *   useful or a false alarm, and name rules that should have fired.
 * - calibration-get: what that feedback says about each threshold, for a
 *   section. Suggestions only; a teacher applies one by saving settings.
 */

import type { ActionHandler } from 'deepspace/worker'
import type { Env } from '../../worker'
import { DEFAULT_FLAG_CONFIG, parseFlagConfig, parseWeights, validateSettings } from '../analysis/config'
import { calibrate, CALIBRATED, type FeedbackSample, type Verdict } from '../analysis/calibration'
import type { Flag, FlagRule } from '../analysis/report'
import { decisionRecordId } from '../lib/decisions'
import { ADMIN_ONLY, NOT_GROUP_STUDENT, REPORT_FIRST, INVALID_FEEDBACK } from './org-errors'
import { fail, isAdmin, sectionAccess, text } from './org-shared'
import { loadAssignment, STAFF } from './groups'
import { loadSubmittedGroup } from './reports'
import { parseJson as parse, toFeedback, type FeedbackRow, type FlagFeedback } from './feedback-shared'

type AssignmentSettingsRow = { sectionId: string; title: string; weights?: string; flagConfig?: string }

export const assignmentSettingsGet: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await loadAssignment(env, tools, userId, params.assignmentId, STAFF)
  if (!access.ok) return fail(access.error)
  const a = access.assignment as unknown as AssignmentSettingsRow
  return {
    success: true,
    data: { weights: parseWeights(a.weights), flagConfig: parseFlagConfig(a.flagConfig) },
  }
}

export const assignmentSettingsSet: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await loadAssignment(env, tools, userId, params.assignmentId, STAFF)
  if (!access.ok) return fail(access.error)
  const valid = validateSettings(params.weights, params.flagConfig)
  if (!valid.ok) return fail(valid.error)
  const saved = await tools.update('assignments', access.assignmentId, {
    weights: JSON.stringify(valid.weights),
    flagConfig: JSON.stringify(valid.flagConfig),
  })
  if (!saved.success) return saved
  return { success: true, data: { weights: valid.weights, flagConfig: valid.flagConfig } }
}

export const flagFeedbackSet: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const loaded = await loadSubmittedGroup(env, tools, userId, params.groupId)
  if (!loaded.ok) return fail(loaded.error)
  const studentId = text(params.studentId, 200)
  if (!studentId || !loaded.scoredMemberIds.includes(studentId)) return fail(NOT_GROUP_STUDENT)

  // Feedback is about the report the teacher is looking at: the cached one.
  const cached = await tools.get<{ flags?: string; measures?: string }>('contribution_reports', loaded.groupId)
  if (!cached.success) return fail(REPORT_FIRST)
  const flags = parse<Flag[]>(cached.data.record.data.flags, []).filter((f) => f.userId === studentId)
  const measures = parse<Record<string, Record<string, number>>>(cached.data.record.data.measures, {})[studentId] ?? {}
  const flagged = new Set(flags.map((f) => f.rule))

  const verdicts: FlagFeedback['verdicts'] = {}
  const rawVerdicts = params.verdicts ?? {}
  if (typeof rawVerdicts !== 'object' || Array.isArray(rawVerdicts)) return fail(INVALID_FEEDBACK)
  for (const [rule, v] of Object.entries(rawVerdicts as Record<string, unknown>)) {
    if (!flagged.has(rule as FlagRule) || (v !== 'useful' && v !== 'false_alarm')) return fail(INVALID_FEEDBACK)
    verdicts[rule as FlagRule] = v
  }
  const rawMissed = params.missed ?? []
  if (!Array.isArray(rawMissed)) return fail(INVALID_FEEDBACK)
  const missed: FlagRule[] = []
  for (const rule of rawMissed) {
    // Only rules with a threshold, and only ones that didn't fire for this student.
    if (typeof rule !== 'string' || !(rule in CALIBRATED) || flagged.has(rule as FlagRule))
      return fail(INVALID_FEEDBACK)
    if (!missed.includes(rule as FlagRule)) missed.push(rule as FlagRule)
  }

  const assignment = await tools.get<AssignmentSettingsRow>('assignments', loaded.group.assignmentId)
  const flagConfig = assignment.success ? parseFlagConfig(assignment.data.record.data.flagConfig) : DEFAULT_FLAG_CONFIG
  const row: FeedbackRow = {
    groupId: loaded.groupId,
    studentId,
    sectionId: loaded.group.sectionId,
    assignmentId: loaded.group.assignmentId,
    verdicts: JSON.stringify(verdicts),
    missed: JSON.stringify(missed),
    measures: JSON.stringify(measures),
    flagConfig: JSON.stringify(flagConfig),
    decidedBy: userId,
    decidedAt: Date.now(),
  }
  const saved = await tools.create<FeedbackRow>('flag_feedback', row, decisionRecordId(loaded.groupId, studentId))
  if (!saved.success) return saved
  return { success: true, data: toFeedback(row) }
}

/** Calibration for a section, from every piece of feedback its teachers gave. */
export const calibrationGet: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await loadAssignment(env, tools, userId, params.assignmentId, STAFF)
  if (!access.ok) return fail(access.error)
  const section = await sectionAccess(env, tools, userId, access.sectionId, STAFF)
  if (!section.ok) return fail(section.error)
  // scope 'department' (the admin only): every section's feedback. Otherwise this section's.
  const department = params.scope === 'department'
  if (department && !(await isAdmin(env, userId))) return fail(ADMIN_ONLY)
  const res = await tools.query<FeedbackRow>('flag_feedback', {
    ...(department ? {} : { where: { sectionId: access.sectionId } }),
    limit: 5000,
  })
  const rows = res.success ? res.data.records.map((r) => r.data) : []
  const samples: FeedbackSample[] = []
  for (const r of rows) {
    const measures = Object.fromEntries(
      Object.entries(parse<Record<string, unknown>>(r.measures, {})).filter(
        (e): e is [string, number] => typeof e[1] === 'number' && Number.isFinite(e[1]),
      ),
    )
    const add = (rule: string, verdict: Verdict) => samples.push({ rule: rule as FlagRule, measures, verdict })
    for (const [rule, v] of Object.entries(parse<Record<string, string>>(r.verdicts, {}))) {
      add(rule, v === 'useful' ? 'useful' : 'false_alarm')
    }
    for (const rule of parse<string[]>(r.missed, [])) add(rule, 'missed')
  }
  const a = access.assignment as unknown as AssignmentSettingsRow
  const flagConfig = parseFlagConfig(a.flagConfig)
  return {
    success: true,
    data: {
      scope: department ? 'department' : 'section',
      feedbackCount: rows.length,
      calibration: calibrate(samples, flagConfig),
      flagConfig,
    },
  }
}

export const feedbackActions: Record<string, ActionHandler<Env>> = {
  'assignment-settings-get': assignmentSettingsGet,
  'assignment-settings-set': assignmentSettingsSet,
  'flag-feedback-set': flagFeedbackSet,
  'calibration-get': calibrationGet,
}
