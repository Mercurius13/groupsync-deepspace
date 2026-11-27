/**
 * Org management (Jason, 2026-11-27):
 *
 * - section-remove-student (section staff): out of the section and out of
 *   every group in it, except finalised groups, which never change.
 * - section-replace-teacher (admin): swap one teacher for another designated
 *   teacher. There is no plain "remove": a section always keeps a teacher.
 * - section-delete / course-delete / department-delete (admin): delete with
 *   everything underneath, down to each group document's keystroke log.
 */

import type { ActionHandler, ActionResult, ActionTools } from 'deepspace/worker'
import type { Env } from '../../worker'
import { parseIdList, serializeIdList } from '../lib/id-list'
import { ADMIN_ONLY, NOT_A_TEACHER } from './org-errors'
import { fail, findMember, isAdmin, sectionAccess, text, type SectionRow } from './org-shared'
import { deleteAssignmentCascade, STAFF, syncSectionGroupDocs } from './groups'

type GroupRow = { memberIds?: string; documentId?: string; finalizedAt?: number | null }

export const sectionRemoveStudent: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await sectionAccess(env, tools, userId, params.sectionId, STAFF)
  if (!access.ok) return fail(access.error)
  const studentId = text(params.userId, 200)
  if (!studentId) return fail('userId is required')
  const member = await findMember(tools, access.sectionId, studentId)
  if (!member.success) return member
  if (!member.data || member.data.data.role !== 'student') return fail('That person is not a student in this section')

  // Out of every (non-finalised) group of the section, keeping group docs' read lists in sync.
  const groups = await tools.query<GroupRow>('groups', { where: { sectionId: access.sectionId }, limit: 500 })
  if (!groups.success) return fail('Group lookup failed')
  let leftGroups = 0
  for (const g of groups.data.records) {
    const ids = parseIdList(g.data.memberIds)
    if (!ids.includes(studentId) || (g.data.finalizedAt ?? 0) > 0) continue
    const rest = ids.filter((id) => id !== studentId)
    const updated = await tools.update('groups', g.recordId, { memberIds: serializeIdList(rest) })
    if (!updated.success) return updated
    leftGroups++
  }
  await syncSectionGroupDocs(tools, access.sectionId, parseIdList(access.section.teacherIds))
  const removed = await tools.remove('section_members', member.data.recordId)
  if (!removed.success) return removed
  return { success: true, data: { removed: studentId, leftGroups } }
}

export const sectionReplaceTeacher: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  if (!(await isAdmin(env, userId))) return fail(ADMIN_ONLY)
  const sectionId = text(params.sectionId, 200)
  const oldId = text(params.oldTeacherId, 200)
  const newId = text(params.newTeacherId, 200)
  if (!sectionId || !oldId || !newId) return fail('sectionId, oldTeacherId and newTeacherId are required')
  if (oldId === newId) return fail('Choose a different teacher')
  const section = await tools.get<SectionRow>('sections', sectionId)
  if (!section.success) return fail('Section not found')
  const teacherIds = parseIdList(section.data.record.data.teacherIds)
  if (!teacherIds.includes(oldId)) return fail('That person does not teach this section')
  const designated = await tools.query('teachers', { where: { userId: newId }, limit: 1 })
  if (!designated.success || designated.data.records.length === 0) return fail(NOT_A_TEACHER)

  const incoming = await findMember(tools, sectionId, newId)
  if (!incoming.success) return incoming
  if (incoming.data?.data.role === 'student') return fail('That user is a student in this section')
  if (!incoming.data) {
    const added = await tools.create('section_members', {
      sectionId,
      userId: newId,
      role: 'teacher',
      joinedAt: Date.now(),
    })
    if (!added.success) return added
  }
  const next = [...teacherIds.filter((id) => id !== oldId), ...(teacherIds.includes(newId) ? [] : [newId])]
  const updated = await tools.update('sections', sectionId, { teacherIds: serializeIdList(next) })
  if (!updated.success) return updated
  const outgoing = await findMember(tools, sectionId, oldId)
  if (outgoing.success && outgoing.data) await tools.remove('section_members', outgoing.data.recordId)
  await syncSectionGroupDocs(tools, sectionId, next)
  return { success: true, data: { sectionId, teacherIds: next } }
}

/** Every per-section record goes; then the section. */
async function deleteSectionCascade(env: Env, tools: ActionTools, sectionId: string): Promise<ActionResult<unknown>> {
  const assignments = await tools.query('assignments', { where: { sectionId }, limit: 500 })
  if (!assignments.success) return fail('Assignment lookup failed')
  for (const a of assignments.data.records) {
    const done = await deleteAssignmentCascade(env, tools, a.recordId)
    if (!done.success) return done
  }
  for (const collection of ['section_members', 'flag_feedback', 'invite_sends', 'section_invites']) {
    for (;;) {
      const r = await tools.deleteWhere(collection, { sectionId }, 500)
      if (!r.success) return r
      if (r.data.deleted < 500) break
    }
  }
  return tools.remove('sections', sectionId)
}

async function deleteCourseCascade(env: Env, tools: ActionTools, courseId: string): Promise<ActionResult<unknown>> {
  const sections = await tools.query('sections', { where: { courseId }, limit: 500 })
  if (!sections.success) return fail('Section lookup failed')
  for (const s of sections.data.records) {
    const done = await deleteSectionCascade(env, tools, s.recordId)
    if (!done.success) return done
  }
  return tools.remove('courses', courseId)
}

export const sectionDelete: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  if (!(await isAdmin(env, userId))) return fail(ADMIN_ONLY)
  const id = text(params.sectionId, 200)
  if (!id) return fail('sectionId is required')
  const done = await deleteSectionCascade(env, tools, id)
  return done.success ? { success: true, data: { deleted: id } } : done
}

export const courseDelete: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  if (!(await isAdmin(env, userId))) return fail(ADMIN_ONLY)
  const id = text(params.courseId, 200)
  if (!id) return fail('courseId is required')
  const done = await deleteCourseCascade(env, tools, id)
  return done.success ? { success: true, data: { deleted: id } } : done
}

export const departmentDelete: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  if (!(await isAdmin(env, userId))) return fail(ADMIN_ONLY)
  const id = text(params.departmentId, 200)
  if (!id) return fail('departmentId is required')
  const courses = await tools.query('courses', { where: { departmentId: id }, limit: 500 })
  if (!courses.success) return fail('Course lookup failed')
  for (const c of courses.data.records) {
    const done = await deleteCourseCascade(env, tools, c.recordId)
    if (!done.success) return done
  }
  const removed = await tools.remove('departments', id)
  return removed.success ? { success: true, data: { deleted: id } } : removed
}

export const orgManageActions: Record<string, ActionHandler<Env>> = {
  'section-remove-student': sectionRemoveStudent,
  'section-replace-teacher': sectionReplaceTeacher,
  'section-delete': sectionDelete,
  'course-delete': courseDelete,
  'department-delete': departmentDelete,
}
