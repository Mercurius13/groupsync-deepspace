/**
 * People and the document library.
 *
 * - person-get: a person's name, roles and email for the profile popup.
 *   Allowed for yourself, the department admin, about the department admin,
 *   and between people who share a section. Never returns ids of others.
 * - my-documents: the caller's documents grouped by section. Students get
 *   their own groups' docs; teachers (and the admin, for every section) get
 *   every group doc in the sections they run, labelled by group name.
 */

import type { ActionHandler, ActionTools } from 'deepspace/worker'
import type { Env } from '../../worker'
import { parseIdList } from '../lib/id-list'
import { isDepartmentAdmin } from '../server/department-admin'
import { PERSON_HIDDEN } from './org-errors'
import { fail, text, type CallerSectionRole, type CourseRow, type MemberRow, type SectionRow } from './org-shared'

type ProfileRow = { userId: string; firstName?: string; lastName?: string }
type UserRow = { name?: string; email?: string }
type GroupRow = {
  assignmentId: string
  sectionId: string
  name: string
  memberIds?: string
  documentId?: string
  submittedAt?: number | null
}
type AssignmentRow = { title: string; dueAt: number }

async function displayName(tools: ActionTools, userId: string): Promise<string> {
  const profile = await tools.query<ProfileRow>('profiles', { where: { userId }, limit: 1 })
  const p = profile.success ? profile.data.records[0]?.data : undefined
  const full = [p?.firstName, p?.lastName].filter(Boolean).join(' ').trim()
  if (full) return full
  const user = await tools.get<UserRow>('users', userId)
  return (user.success && user.data.record.data.name) || 'Unnamed user'
}

async function memberships(tools: ActionTools, userId: string) {
  const res = await tools.query<MemberRow>('section_members', { where: { userId }, limit: 200 })
  return res.success ? res.data.records.map((r) => r.data) : null
}

export async function sectionLabel(tools: ActionTools, section: SectionRow): Promise<string> {
  const course = await tools.get<CourseRow>('courses', section.courseId)
  const c = course.success ? course.data.record.data : null
  return `${c ? `${c.code} ${c.title} — ` : ''}${section.term} ${section.name}`
}

export interface PersonView {
  name: string
  email: string
  isDepartmentAdmin: boolean
  /** Sections both of you are in, with this person's role there. */
  sharedSections: { label: string; role: 'teacher' | 'student' }[]
}

export const personGet: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const targetId = text(params.userId, 200)
  if (!targetId) return fail(PERSON_HIDDEN)

  const [mine, theirs] = await Promise.all([memberships(tools, userId), memberships(tools, targetId)])
  if (!mine || !theirs) return fail('Lookup failed')
  const mySections = new Set(mine.map((m) => m.sectionId))
  const shared = theirs.filter((m) => mySections.has(m.sectionId))

  const allowed =
    targetId === userId || isDepartmentAdmin(env, userId) || isDepartmentAdmin(env, targetId) || shared.length > 0
  if (!allowed) return fail(PERSON_HIDDEN)

  const user = await tools.get<UserRow>('users', targetId)
  if (!user.success) return fail(PERSON_HIDDEN)

  const sharedSections: PersonView['sharedSections'] = []
  for (const m of isDepartmentAdmin(env, userId) ? theirs : shared) {
    const section = await tools.get<SectionRow>('sections', m.sectionId)
    if (section.success)
      sharedSections.push({ label: await sectionLabel(tools, section.data.record.data), role: m.role })
  }
  const view: PersonView = {
    name: await displayName(tools, targetId),
    email: user.data.record.data.email ?? '',
    isDepartmentAdmin: isDepartmentAdmin(env, targetId),
    sharedSections,
  }
  return { success: true, data: view }
}

export interface LibraryDoc {
  documentId: string
  groupId: string
  groupName: string
  assignmentTitle: string
  submitted: boolean
  /** Staff can open a group doc only after it is submitted. */
  canOpen: boolean
}

export interface LibrarySection {
  sectionId: string
  label: string
  role: CallerSectionRole
  docs: LibraryDoc[]
}

export const myDocuments: ActionHandler<Env> = async ({ userId, tools, env }) => {
  const admin = isDepartmentAdmin(env, userId)
  const roles = new Map<string, CallerSectionRole>()
  if (admin) {
    const all = await tools.query<SectionRow>('sections', { limit: 500 })
    if (!all.success) return fail('Section lookup failed')
    for (const s of all.data.records) roles.set(s.recordId, 'admin')
  }
  const mine = await memberships(tools, userId)
  if (!mine) return fail('Membership lookup failed')
  for (const m of mine) if (!roles.has(m.sectionId)) roles.set(m.sectionId, m.role)
  // A section's teacher sees it as a teacher even when also the admin.
  for (const m of mine) if (m.role === 'teacher') roles.set(m.sectionId, 'teacher')

  const sections: LibrarySection[] = []
  for (const [sectionId, role] of roles) {
    const section = await tools.get<SectionRow>('sections', sectionId)
    if (!section.success) continue
    const [groups, assignments] = await Promise.all([
      tools.query<GroupRow>('groups', { where: { sectionId }, limit: 500 }),
      tools.query<AssignmentRow>('assignments', { where: { sectionId }, limit: 200 }),
    ])
    if (!groups.success || !assignments.success) return fail('Group lookup failed')
    const titles = new Map(assignments.data.records.map((a) => [a.recordId, a.data.title]))
    const docs: LibraryDoc[] = groups.data.records
      .filter((g) => g.data.documentId)
      .filter((g) => role !== 'student' || parseIdList(g.data.memberIds).includes(userId))
      .map((g) => {
        const submitted = typeof g.data.submittedAt === 'number' && g.data.submittedAt > 0
        return {
          documentId: g.data.documentId!,
          groupId: g.recordId,
          groupName: g.data.name,
          assignmentTitle: titles.get(g.data.assignmentId) ?? 'Assignment',
          submitted,
          canOpen: role === 'student' || submitted,
        }
      })
      .sort((a, b) => a.assignmentTitle.localeCompare(b.assignmentTitle) || a.groupName.localeCompare(b.groupName))
    if (role === 'student' && docs.length === 0) continue
    sections.push({ sectionId, label: await sectionLabel(tools, section.data.record.data), role, docs })
  }
  sections.sort((a, b) => a.label.localeCompare(b.label))
  return { success: true, data: { sections } }
}

export const peopleActions: Record<string, ActionHandler<Env>> = {
  'person-get': personGet,
  'my-documents': myDocuments,
}
