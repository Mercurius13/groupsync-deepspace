/**
 * P2 actions: add students, assignments, groups (with their group document),
 * and submission. Rules: CLAUDE.md §2 "Access rules".
 *
 * "Staff" = the section's teachers and the app admin. Staff organise
 * students; only a group's members open its document or submit it. Every
 * handler checks the caller's role before reading or writing anything else.
 */

import type { ActionHandler, ActionResult, ActionTools } from 'deepspace/worker'
import type { Env } from '../../worker'
import { parseIdList, serializeIdList } from '../lib/id-list'
import { DEFAULT_FLAG_CONFIG, DEFAULT_WEIGHTS } from '../analysis/config'
import { findUserIdByEmail } from './user-lookup'
import { GROUP_FINALIZED, NOT_A_MEMBER, NOT_IN_GROUP, NOT_SUBMITTED } from './org-errors'
import {
  fail,
  findMember,
  sectionAccess,
  text,
  type CallerSectionRole,
  type MemberRow,
  type SectionRow,
} from './org-shared'

export const STAFF = ['teacher', 'admin'] as const
const ANY_MEMBER = ['teacher', 'student', 'admin'] as const

type AssignmentRow = {
  sectionId: string
  title: string
  prompt?: string
  dueAt: number
  weights?: string
  flagConfig?: string
}

type GroupRow = {
  assignmentId: string
  sectionId: string
  name: string
  memberIds?: string
  documentId?: string
  submittedAt?: number | null
  submittedBy?: string
  submittedMemberIds?: string
  reopenHistory?: string
  finalizedAt?: number | null
  finalizedBy?: string
}

export interface ReopenEntry {
  submittedAt: number
  submittedBy: string | null
  reopenedAt: number
  reopenedBy: string
}

export interface GroupSummary {
  groupId: string
  name: string
  memberIds: string[]
  documentId: string | null
  submittedAt: number | null
  submittedBy: string | null
  /** Members when the group submitted (what the report scores); null before submission. */
  submittedMemberIds: string[] | null
  reopenHistory: ReopenEntry[]
  finalizedAt: number | null
}

function summarizeGroup(groupId: string, g: GroupRow): GroupSummary {
  return {
    groupId,
    name: g.name,
    memberIds: parseIdList(g.memberIds),
    documentId: g.documentId || null,
    submittedAt: typeof g.submittedAt === 'number' && g.submittedAt > 0 ? g.submittedAt : null,
    submittedBy: g.submittedBy || null,
    submittedMemberIds: g.submittedMemberIds ? parseIdList(g.submittedMemberIds) : null,
    reopenHistory: parseHistory(g.reopenHistory),
    finalizedAt: typeof g.finalizedAt === 'number' && g.finalizedAt > 0 ? g.finalizedAt : null,
  }
}

function isFinalized(g: GroupRow): boolean {
  return typeof g.finalizedAt === 'number' && g.finalizedAt > 0
}

function parseHistory(raw: string | undefined): ReopenEntry[] {
  try {
    const v: unknown = raw ? JSON.parse(raw) : []
    return Array.isArray(v) ? (v as ReopenEntry[]) : []
  } catch {
    return []
  }
}

function idArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 50) return null
  if (!value.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 200)) return null
  return [...new Set(value as string[])]
}

export async function loadAssignment(
  env: Env,
  tools: ActionTools,
  userId: string,
  rawAssignmentId: unknown,
  allowed: readonly CallerSectionRole[],
) {
  const assignmentId = text(rawAssignmentId, 200)
  if (!assignmentId) return { ok: false as const, error: NOT_A_MEMBER }
  const assignment = await tools.get<AssignmentRow>('assignments', assignmentId)
  if (!assignment.success) return { ok: false as const, error: NOT_A_MEMBER }
  const access = await sectionAccess(env, tools, userId, assignment.data.record.data.sectionId, allowed)
  if (!access.ok) return access
  return { ...access, assignmentId, assignment: assignment.data.record.data }
}

async function loadGroup(
  env: Env,
  tools: ActionTools,
  userId: string,
  rawGroupId: unknown,
  allowed: readonly CallerSectionRole[],
) {
  const groupId = text(rawGroupId, 200)
  if (!groupId) return { ok: false as const, error: NOT_A_MEMBER }
  const group = await tools.get<GroupRow>('groups', groupId)
  if (!group.success) return { ok: false as const, error: NOT_A_MEMBER }
  const access = await sectionAccess(env, tools, userId, group.data.record.data.sectionId, allowed)
  if (!access.ok) return access
  return { ...access, groupId, group: group.data.record.data }
}

async function groupsOfAssignment(tools: ActionTools, assignmentId: string) {
  const res = await tools.query<GroupRow>('groups', { where: { assignmentId }, limit: 200 })
  return res.success ? res.data.records : null
}

/**
 * Every id must be a student of the section and not already in another group
 * of this assignment (`exceptGroupId` is the group being edited).
 */
async function validateMembers(
  tools: ActionTools,
  sectionId: string,
  assignmentId: string,
  memberIds: string[],
  exceptGroupId: string | null,
): Promise<ActionResult<true>> {
  const roster = await tools.query<MemberRow>('section_members', { where: { sectionId }, limit: 500 })
  if (!roster.success) return fail('Roster lookup failed')
  const students = new Set(roster.data.records.filter((r) => r.data.role === 'student').map((r) => r.data.userId))
  const notStudent = memberIds.find((id) => !students.has(id))
  if (notStudent) return fail('Every group member must be a student in this section')

  const groups = await groupsOfAssignment(tools, assignmentId)
  if (!groups) return fail('Group lookup failed')
  for (const g of groups) {
    if (g.recordId === exceptGroupId) continue
    if (parseIdList(g.data.memberIds).some((id) => memberIds.includes(id))) {
      return fail(`A student is already in group "${g.data.name}" for this assignment`)
    }
  }
  return { success: true, data: true }
}

/** Keep the group doc's record-level lists in step with the group (record reads, UI labels). */
async function syncGroupDoc(
  tools: ActionTools,
  documentId: string,
  memberIds: string[],
  teacherIds: string[],
): Promise<ActionResult<unknown>> {
  return tools.update('documents', documentId, {
    editors: serializeIdList(memberIds),
    collaborators: serializeIdList([...memberIds, ...teacherIds]),
  })
}

/** After a teacher is added to a section, let them read its group docs' records. */
export async function syncSectionGroupDocs(tools: ActionTools, sectionId: string, teacherIds: string[]): Promise<void> {
  const groups = await tools.query<GroupRow>('groups', { where: { sectionId }, limit: 500 })
  if (!groups.success) return
  for (const g of groups.data.records) {
    if (g.data.documentId) await syncGroupDoc(tools, g.data.documentId, parseIdList(g.data.memberIds), teacherIds)
  }
}

/** Staff: add a student to the section by email. Idempotent. */
export const sectionAddStudent: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await sectionAccess(env, tools, userId, params.sectionId, STAFF)
  if (!access.ok) return fail(access.error)
  const email = text(params.email, 320)
  if (!email) return fail('email is required')
  const lookup = await findUserIdByEmail(tools, email)
  if (!lookup.success) return lookup
  if (!lookup.data.found) {
    return fail('No one with that email has signed in to GroupSync yet. Ask them to sign in once.')
  }
  const studentId = lookup.data.userId
  const existing = await findMember(tools, access.sectionId, studentId)
  if (!existing.success) return existing
  if (existing.data?.data.role === 'teacher') return fail('That user is a teacher in this section')
  if (!existing.data) {
    const added = await tools.create<MemberRow>('section_members', {
      sectionId: access.sectionId,
      userId: studentId,
      role: 'student',
      joinedAt: Date.now(),
    })
    if (!added.success) return added
  }
  return { success: true, data: { userId: studentId } }
}

/** Staff: create an assignment with default weights and flag thresholds. */
export const assignmentCreate: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await sectionAccess(env, tools, userId, params.sectionId, STAFF)
  if (!access.ok) return fail(access.error)
  const title = text(params.title, 200)
  const prompt = typeof params.prompt === 'string' ? params.prompt.trim().slice(0, 5000) : ''
  const dueAt = typeof params.dueAt === 'number' ? params.dueAt : Date.parse(String(params.dueAt ?? ''))
  if (!title) return fail('title is required')
  if (!Number.isFinite(dueAt) || dueAt <= 0) return fail('dueAt must be a date')
  const created = await tools.create<AssignmentRow>('assignments', {
    sectionId: access.sectionId,
    title,
    prompt,
    dueAt,
    weights: JSON.stringify(DEFAULT_WEIGHTS),
    flagConfig: JSON.stringify(DEFAULT_FLAG_CONFIG),
  })
  if (!created.success) return created
  return { success: true, data: { assignmentId: created.data.recordId } }
}

export interface AssignmentSummary {
  assignmentId: string
  title: string
  prompt: string
  dueAt: number
}

/** Any section member or admin: the section's assignments. */
export const assignmentList: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await sectionAccess(env, tools, userId, params.sectionId, ANY_MEMBER)
  if (!access.ok) return fail(access.error)
  const res = await tools.query<AssignmentRow>('assignments', {
    where: { sectionId: access.sectionId },
    orderBy: 'dueAt',
    orderDir: 'asc',
    limit: 200,
  })
  if (!res.success) return fail('Assignment lookup failed')
  const assignments: AssignmentSummary[] = res.data.records.map((r) => ({
    assignmentId: r.recordId,
    title: r.data.title,
    prompt: r.data.prompt ?? '',
    dueAt: r.data.dueAt,
  }))
  return { success: true, data: { assignments } }
}

/** Section member or admin: the assignment and its groups — staff see all, a student only their own. */
export const assignmentGet: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await loadAssignment(env, tools, userId, params.assignmentId, ANY_MEMBER)
  if (!access.ok) return fail(access.error)
  const groups = await groupsOfAssignment(tools, access.assignmentId)
  if (!groups) return fail('Group lookup failed')
  const visible = groups
    .map((g) => summarizeGroup(g.recordId, g.data))
    .filter((g) => access.role !== 'student' || g.memberIds.includes(userId))
  return {
    success: true,
    data: {
      assignmentId: access.assignmentId,
      sectionId: access.sectionId,
      title: access.assignment.title,
      prompt: access.assignment.prompt ?? '',
      dueAt: access.assignment.dueAt,
      role: access.role,
      groups: visible,
    },
  }
}

/** Staff: create a group of section students and its group document. */
export const groupCreate: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await loadAssignment(env, tools, userId, params.assignmentId, STAFF)
  if (!access.ok) return fail(access.error)
  const name = text(params.name, 120)
  const memberIds = idArray(params.memberIds ?? [])
  if (!name) return fail('name is required')
  if (!memberIds) return fail('memberIds must be a list of user ids')
  const valid = await validateMembers(tools, access.sectionId, access.assignmentId, memberIds, null)
  if (!valid.success) return valid

  const group = await tools.create<GroupRow>('groups', {
    assignmentId: access.assignmentId,
    sectionId: access.sectionId,
    name,
    memberIds: serializeIdList(memberIds),
    documentId: '',
  })
  if (!group.success) return group
  const groupId = group.data.recordId

  const teacherIds = parseIdList(access.section.teacherIds)
  // ownerId is stamped with the caller (userBound); for a group doc it confers
  // nothing — access comes from the group (src/server/group-access.ts).
  const doc = await tools.create('documents', {
    title: `${access.assignment.title} — ${name}`,
    content: '',
    ownerId: userId,
    editors: serializeIdList(memberIds),
    collaborators: serializeIdList([...memberIds, ...teacherIds]),
    folderId: '',
    groupId,
  })
  if (!doc.success) return doc
  const linked = await tools.update<GroupRow>('groups', groupId, { documentId: doc.data.recordId })
  if (!linked.success) return linked
  return { success: true, data: { groupId, documentId: doc.data.recordId } }
}

/** Staff: replace a group's members; the doc's lists follow in the same call. */
export const groupSetMembers: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await loadGroup(env, tools, userId, params.groupId, STAFF)
  if (!access.ok) return fail(access.error)
  if (isFinalized(access.group)) return fail(GROUP_FINALIZED)
  const memberIds = idArray(params.memberIds)
  if (!memberIds) return fail('memberIds must be a list of user ids')
  const valid = await validateMembers(tools, access.sectionId, access.group.assignmentId, memberIds, access.groupId)
  if (!valid.success) return valid
  const updated = await tools.update<GroupRow>('groups', access.groupId, { memberIds: serializeIdList(memberIds) })
  if (!updated.success) return updated
  if (access.group.documentId) {
    const synced = await syncGroupDoc(
      tools,
      access.group.documentId,
      memberIds,
      parseIdList((access.section as SectionRow).teacherIds),
    )
    if (!synced.success) return synced
  }
  return { success: true, data: { groupId: access.groupId, memberIds } }
}

/** Staff: move one student into this group, out of whichever group of the same assignment had them. */
export const groupMoveStudent: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await loadGroup(env, tools, userId, params.groupId, STAFF)
  if (!access.ok) return fail(access.error)
  if (isFinalized(access.group)) return fail(GROUP_FINALIZED)
  const studentId = text(params.userId, 200)
  if (!studentId) return fail('userId is required')
  const member = await findMember(tools, access.sectionId, studentId)
  if (!member.success) return member
  if (member.data?.data.role !== 'student') return fail('Every group member must be a student in this section')

  const groups = await groupsOfAssignment(tools, access.group.assignmentId)
  if (!groups) return fail('Group lookup failed')
  const teacherIds = parseIdList((access.section as SectionRow).teacherIds)
  for (const g of groups) {
    if (g.recordId === access.groupId) continue
    const ids = parseIdList(g.data.memberIds)
    if (!ids.includes(studentId)) continue
    if (isFinalized(g.data)) return fail(GROUP_FINALIZED)
    const rest = ids.filter((id) => id !== studentId)
    const removed = await tools.update<GroupRow>('groups', g.recordId, { memberIds: serializeIdList(rest) })
    if (!removed.success) return removed
    if (g.data.documentId) await syncGroupDoc(tools, g.data.documentId, rest, teacherIds)
  }
  const next = [...new Set([...parseIdList(access.group.memberIds), studentId])]
  const added = await tools.update<GroupRow>('groups', access.groupId, { memberIds: serializeIdList(next) })
  if (!added.success) return added
  if (access.group.documentId) await syncGroupDoc(tools, access.group.documentId, next, teacherIds)
  return { success: true, data: { groupId: access.groupId, memberIds: next } }
}

/**
 * Staff: delete an assignment with its groups and their document records.
 * The documents' Yjs content stays in its room but is unreachable: the
 * socket and log routes fail closed once the record is gone.
 */
export const assignmentDelete: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await loadAssignment(env, tools, userId, params.assignmentId, STAFF)
  if (!access.ok) return fail(access.error)
  return deleteAssignmentCascade(env, tools, access.assignmentId)
}

/**
 * Deletes an assignment and everything under it: each group, its document
 * record and keystroke log, report cache, decisions and feedback. Shared by
 * assignment-delete (staff) and the admin's section/course/department deletes.
 */
export async function deleteAssignmentCascade(
  env: Env,
  tools: ActionTools,
  assignmentId: string,
): Promise<ActionResult<{ deletedGroups: number }>> {
  const groups = await groupsOfAssignment(tools, assignmentId)
  if (!groups) return fail('Group lookup failed')
  for (const g of groups) {
    if (g.data.documentId) {
      // The keystroke history goes too; nothing reaches a deleted document's room any more.
      const stub = env.YJS_ROOMS.get(env.YJS_ROOMS.idFromName(g.data.documentId))
      await stub.fetch(new Request('https://yjs-room/log/purge', { method: 'POST' })).catch(() => null)
      const doc = await tools.remove('documents', g.data.documentId)
      if (!doc.success && !doc.error.startsWith('Record not found')) return doc
    }
    await tools.remove('contribution_reports', g.recordId)
    for (const collection of ['teacher_decisions', 'flag_feedback']) {
      const removed = await tools.deleteWhere(collection, { groupId: g.recordId }, 500)
      if (!removed.success) return removed
    }
    const removed = await tools.remove('groups', g.recordId)
    if (!removed.success) return removed
  }
  const removed = await tools.remove('assignments', assignmentId)
  if (!removed.success) return removed
  return { success: true, data: { deletedGroups: groups.length } }
}

/**
 * Where a group document belongs, for the editor's "Go to submission" link.
 * Group members and section staff only; anyone else gets the same refusal as
 * for a missing document.
 */
export const documentAssignment: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const documentId = text(params.documentId, 200)
  if (!documentId) return fail(NOT_A_MEMBER)
  const doc = await tools.get<{ groupId?: string }>('documents', documentId)
  if (!doc.success || !doc.data.record.data.groupId) return fail(NOT_A_MEMBER)
  const access = await loadGroup(env, tools, userId, doc.data.record.data.groupId, ANY_MEMBER)
  if (!access.ok) return fail(access.error)
  const isMember = parseIdList(access.group.memberIds).includes(userId)
  if (access.role === 'student' && !isMember) return fail(NOT_IN_GROUP)
  const g = summarizeGroup(access.groupId, access.group)
  return {
    success: true,
    data: {
      sectionId: access.sectionId,
      assignmentId: access.group.assignmentId,
      groupName: g.name,
      submittedAt: g.submittedAt,
      isMember,
      finalizedAt: g.finalizedAt,
    },
  }
}

/** A group member: submit the group's work. One-way; repeating it is a no-op. */
export const groupSubmit: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await loadGroup(env, tools, userId, params.groupId, ['student'])
  if (!access.ok) return fail(access.error === NOT_A_MEMBER ? NOT_A_MEMBER : NOT_IN_GROUP)
  if (!parseIdList(access.group.memberIds).includes(userId)) return fail(NOT_IN_GROUP)
  const current = summarizeGroup(access.groupId, access.group)
  if (current.submittedAt) return { success: true, data: { submittedAt: current.submittedAt, alreadySubmitted: true } }
  const submittedAt = Date.now()
  // Snapshot who is in the group now: the report scores these members, whatever happens later.
  const updated = await tools.update<GroupRow>('groups', access.groupId, {
    submittedAt,
    submittedBy: userId,
    submittedMemberIds: access.group.memberIds ?? '[]',
  })
  if (!updated.success) return updated
  return { success: true, data: { submittedAt, alreadySubmitted: false } }
}

/**
 * Staff: reopen a submitted group so its students can resubmit. The earlier
 * submission is kept in reopenHistory. Teachers lose access again until the
 * group resubmits; the next submission snapshots membership afresh, so a
 * student removed meanwhile is simply not scored (their text is credited to
 * nobody, never to a teammate). Not possible once grades are finalised.
 */
export const groupReopen: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await loadGroup(env, tools, userId, params.groupId, STAFF)
  if (!access.ok) return fail(access.error)
  const g = summarizeGroup(access.groupId, access.group)
  if (g.finalizedAt) return fail(GROUP_FINALIZED)
  if (!g.submittedAt) return fail(NOT_SUBMITTED)
  const history: ReopenEntry[] = [
    ...g.reopenHistory,
    { submittedAt: g.submittedAt, submittedBy: g.submittedBy, reopenedAt: Date.now(), reopenedBy: userId },
  ]
  const updated = await tools.update<GroupRow>('groups', access.groupId, {
    submittedAt: null,
    submittedBy: '',
    submittedMemberIds: '',
    reopenHistory: JSON.stringify(history),
  })
  if (!updated.success) return updated
  return { success: true, data: { reopened: true, reopenHistory: history } }
}

export const groupActions: Record<string, ActionHandler<Env>> = {
  'section-add-student': sectionAddStudent,
  'assignment-create': assignmentCreate,
  'assignment-list': assignmentList,
  'assignment-get': assignmentGet,
  'assignment-delete': assignmentDelete,
  'group-create': groupCreate,
  'group-set-members': groupSetMembers,
  'group-move-student': groupMoveStudent,
  'group-submit': groupSubmit,
  'group-reopen': groupReopen,
  'document-assignment': documentAssignment,
}
