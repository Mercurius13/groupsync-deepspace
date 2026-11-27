/**
 * Org actions (P1): sections, teacher assignment, join codes, membership reads.
 *
 * Actions run RBAC-off (see src/server/action-routes.ts), so every handler
 * here is its own authorization boundary: it loads the caller's app role or
 * section membership first and rejects unless they hold the required role.
 * Each rejection path has a test in tests/api.spec.ts.
 *
 * Non-members get one answer for "no such section" and "not yours", so
 * section ids can't be probed.
 */

import type { ActionHandler, ActionResult, ActionTools } from 'deepspace/worker'
import type { Env } from '../../worker'
import { generateJoinCode, JOIN_LOCK_MAX, joinLockRemainingMs, normalizeJoinCode } from '../lib/join-code'
import { parseIdList, serializeIdList } from '../lib/id-list'
import { findUserIdByEmail } from './user-lookup'
import { syncSectionGroupDocs } from './groups'
import { ADMIN_ONLY, INVALID_JOIN_CODE, NOT_A_TEACHER, STILL_TEACHING, TOO_MANY_JOIN_ATTEMPTS } from './org-errors'
import { isDepartmentAdmin as isDepartmentAdminId } from '../server/department-admin'

type TeacherRow = { userId: string; designatedAt: number }
import {
  fail,
  findMember,
  isAdmin,
  sectionAccess,
  text,
  type CallerSectionRole,
  type CourseRow,
  type DepartmentRow,
  type MemberRow,
  type SectionRow,
} from './org-shared'

export type { CallerSectionRole }

const CODE_ATTEMPTS = 5

async function withUniqueJoinCode<T>(
  write: (code: string) => Promise<ActionResult<T>>,
): Promise<ActionResult<T & { joinCode: string }>> {
  for (let attempt = 0; attempt < CODE_ATTEMPTS; attempt++) {
    const code = generateJoinCode()
    const res = await write(code)
    if (res.success) return { success: true, data: { ...res.data, joinCode: code } }
    if (!res.error.startsWith('Duplicate')) return fail(res.error)
  }
  return fail('Could not generate a unique join code; try again')
}

/** Admin: create a department. */
export const departmentCreate: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  if (!(await isAdmin(env, userId))) return fail(ADMIN_ONLY)
  const name = text(params.name, 120)
  const code = text(params.code, 20)?.toUpperCase()
  if (!name || !code) return fail('name and code are required')
  const created = await tools.create<DepartmentRow>('departments', { name, code })
  if (!created.success)
    return created.error.startsWith('Duplicate') ? fail(`Department code ${code} already exists`) : created
  return { success: true, data: { departmentId: created.data.recordId } }
}

/** Admin: create a course in a department. */
export const courseCreate: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  if (!(await isAdmin(env, userId))) return fail(ADMIN_ONLY)
  const departmentId = text(params.departmentId, 200)
  const code = text(params.code, 20)?.toUpperCase()
  const title = text(params.title, 200)
  if (!departmentId || !code || !title) return fail('departmentId, code and title are required')
  const dept = await tools.get<DepartmentRow>('departments', departmentId)
  if (!dept.success) return fail('Department not found')
  const created = await tools.create<CourseRow>('courses', { departmentId, code, title })
  if (!created.success)
    return created.error.startsWith('Duplicate') ? fail(`Course ${code} already exists in that department`) : created
  return { success: true, data: { courseId: created.data.recordId } }
}

/** Admin: create a section with a fresh join code and no teachers. */
export const sectionCreate: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  if (!(await isAdmin(env, userId))) return fail(ADMIN_ONLY)
  const courseId = text(params.courseId, 200)
  const term = text(params.term, 60)
  const name = text(params.name, 120)
  if (!courseId || !term || !name) return fail('courseId, term and name are required')
  const course = await tools.get<CourseRow>('courses', courseId)
  if (!course.success) return fail('Course not found')

  const created = await withUniqueJoinCode((joinCode) =>
    tools.create<SectionRow>('sections', { courseId, term, name, teacherIds: '[]', joinCode }),
  )
  if (!created.success) return created
  return { success: true, data: { sectionId: created.data.recordId, joinCode: created.data.joinCode } }
}

/** Admin: make the user with this email a teacher of the section. Idempotent. */
export const sectionAssignTeacher: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  if (!(await isAdmin(env, userId))) return fail(ADMIN_ONLY)
  const sectionId = text(params.sectionId, 200)
  if (!sectionId) return fail('sectionId is required')
  const section = await tools.get<SectionRow>('sections', sectionId)
  if (!section.success) return fail('Section not found')

  // Pick by user (the admin page's teacher list) or by email.
  let teacherId = text(params.userId, 200)
  if (!teacherId) {
    const email = text(params.email, 320)
    if (!email) return fail('Choose a teacher')
    const lookup = await findUserIdByEmail(tools, email)
    if (!lookup.success) return lookup
    if (!lookup.data.found) {
      return fail('No one with that email has signed in to GroupSync yet. Ask them to sign in once.')
    }
    teacherId = lookup.data.userId
  }
  if (!(await isDesignatedTeacher(tools, teacherId))) return fail(NOT_A_TEACHER)

  const existing = await findMember(tools, sectionId, teacherId)
  if (!existing.success) return existing
  if (existing.data?.data.role === 'student') return fail('That user is a student in this section')
  if (!existing.data) {
    const added = await tools.create<MemberRow>('section_members', {
      sectionId,
      userId: teacherId,
      role: 'teacher',
      joinedAt: Date.now(),
    })
    if (!added.success) return added
  }

  // The membership row is the source of truth; teacherIds is the RBAC read
  // list derived from it. A retry repairs a failure between the two writes.
  const teacherIds = parseIdList(section.data.record.data.teacherIds)
  if (!teacherIds.includes(teacherId)) {
    const updated = await tools.update<SectionRow>('sections', sectionId, {
      teacherIds: serializeIdList([...teacherIds, teacherId]),
    })
    if (!updated.success) return updated
    // Existing group docs in this section must list the new teacher for record reads.
    await syncSectionGroupDocs(tools, sectionId, [...teacherIds, teacherId])
  }
  return { success: true, data: { userId: teacherId } }
}

/** Any signed-in user: join a section as a student by its code. Idempotent. */
export const sectionJoin: ActionHandler<Env> = async ({ userId, params, tools }) => {
  if (userId.startsWith('anon-')) return fail('Sign in to join a section')
  const joinCode = normalizeJoinCode(params.joinCode)
  if (!joinCode) return fail(INVALID_JOIN_CODE)
  // Lockout: 5 wrong codes in 10 minutes. While locked even a right code is refused,
  // or guessing would simply continue.
  const now = Date.now()
  const misses = await tools.query<{ at: number }>('join_attempts', {
    where: { userId },
    orderBy: 'at',
    orderDir: 'desc',
    limit: JOIN_LOCK_MAX,
  })
  const lockedMs = joinLockRemainingMs(misses.success ? misses.data.records.map((r) => r.data.at) : [], now)
  if (lockedMs > 0) return fail(`${TOO_MANY_JOIN_ATTEMPTS} Try again in ${Math.ceil(lockedMs / 60_000)} min.`)
  const found = await tools.query<SectionRow>('sections', { where: { joinCode }, limit: 1 })
  if (!found.success) return fail('Section lookup failed')
  const section = found.data.records[0]
  if (!section) {
    await tools.create('join_attempts', { userId, at: now })
    return fail(INVALID_JOIN_CODE)
  }
  const sectionId = section.recordId

  const existing = await findMember(tools, sectionId, userId)
  if (!existing.success) return existing
  if (existing.data) {
    return { success: true, data: { sectionId, role: existing.data.data.role, alreadyMember: true } }
  }
  const added = await tools.create<MemberRow>('section_members', {
    sectionId,
    userId,
    role: 'student',
    joinedAt: Date.now(),
  })
  if (!added.success) {
    // A concurrent join already wrote the row (uniqueOn sectionId+userId).
    const again = await findMember(tools, sectionId, userId)
    if (again.success && again.data) {
      return { success: true, data: { sectionId, role: again.data.data.role, alreadyMember: true } }
    }
    return added
  }
  return { success: true, data: { sectionId, role: 'student' as const, alreadyMember: false } }
}

/** Section teacher or admin: replace the join code. The old code stops working. */
export const sectionRegenerateJoinCode: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await sectionAccess(env, tools, userId, params.sectionId, ['teacher', 'admin'])
  if (!access.ok) return fail(access.error)
  const res = await withUniqueJoinCode((joinCode) =>
    tools.update<SectionRow>('sections', access.sectionId, { joinCode }),
  )
  if (!res.success) return res
  return { success: true, data: { joinCode: res.data.joinCode } }
}

export interface SectionSummary {
  sectionId: string
  term: string
  name: string
  course: { code: string; title: string } | null
  department: { name: string; code: string } | null
  teacherIds: string[]
  role: CallerSectionRole
  /** Present for teachers and admins only. */
  joinCode?: string
}

async function summarize(
  tools: ActionTools,
  sectionId: string,
  section: SectionRow,
  role: CallerSectionRole,
): Promise<SectionSummary> {
  const course = await tools.get<CourseRow>('courses', section.courseId)
  const courseData = course.success ? course.data.record.data : null
  const department = courseData ? await tools.get<DepartmentRow>('departments', courseData.departmentId) : null
  return {
    sectionId,
    term: section.term,
    name: section.name,
    course: courseData ? { code: courseData.code, title: courseData.title } : null,
    department: department?.success
      ? { name: department.data.record.data.name, code: department.data.record.data.code }
      : null,
    teacherIds: parseIdList(section.teacherIds),
    role,
    ...(role === 'student' ? {} : { joinCode: section.joinCode }),
  }
}

/** Section member or admin: the section's details; the join code only for teachers/admins. */
export const sectionGet: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await sectionAccess(env, tools, userId, params.sectionId, ['teacher', 'student', 'admin'])
  if (!access.ok) return fail(access.error)
  return { success: true, data: await summarize(tools, access.sectionId, access.section, access.role) }
}

/** The caller's own sections. Reads only rows whose userId is the caller. */
export const mySections: ActionHandler<Env> = async ({ userId, tools }) => {
  const rows = await tools.query<MemberRow>('section_members', { where: { userId }, limit: 200 })
  if (!rows.success) return fail('Membership lookup failed')
  const sections: SectionSummary[] = []
  for (const row of rows.data.records) {
    const section = await tools.get<SectionRow>('sections', row.data.sectionId)
    if (section.success) {
      sections.push(await summarize(tools, row.data.sectionId, section.data.record.data, row.data.role))
    }
  }
  return { success: true, data: { sections } }
}

/** Section teacher or admin: the roster (ids and roles; names come from the client roster). */
export const sectionMembers: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  const access = await sectionAccess(env, tools, userId, params.sectionId, ['teacher', 'admin'])
  if (!access.ok) return fail(access.error)
  const rows = await tools.query<MemberRow>('section_members', {
    where: { sectionId: access.sectionId },
    orderBy: 'joinedAt',
    orderDir: 'asc',
    limit: 500,
  })
  if (!rows.success) return fail('Roster lookup failed')
  return {
    success: true,
    data: {
      members: rows.data.records.map((r) => ({
        userId: r.data.userId,
        role: r.data.role,
        joinedAt: r.data.joinedAt,
      })),
    },
  }
}

async function isDesignatedTeacher(tools: ActionTools, userId: string): Promise<boolean> {
  const res = await tools.query<TeacherRow>('teachers', { where: { userId }, limit: 1 })
  return res.success && res.data.records.length > 0
}

/** The caller's GroupSync roles, for the UI (nav, badges). Actions re-check on their own. */
export const me: ActionHandler<Env> = async ({ userId, tools, env }) => ({
  success: true,
  data: {
    isDepartmentAdmin: await isAdmin(env, userId),
    isTeacher: await isDesignatedTeacher(tools, userId),
  },
})

export interface TeacherCandidate {
  userId: string
  name: string
  email: string
  isTeacher: boolean
}

/** Admin: everyone who has signed in, with whether they are a designated teacher. */
export const teacherList: ActionHandler<Env> = async ({ userId, tools, env }) => {
  if (!(await isAdmin(env, userId))) return fail(ADMIN_ONLY)
  const [users, profiles, teachers] = await Promise.all([
    tools.query<{ name?: string; email?: string }>('users', { limit: 500 }),
    tools.query<{ userId: string; firstName?: string; lastName?: string }>('profiles', { limit: 500 }),
    tools.query<TeacherRow>('teachers', { limit: 500 }),
  ])
  if (!users.success || !profiles.success || !teachers.success) return fail('User lookup failed')
  const names = new Map(
    profiles.data.records.map((p) => [p.data.userId, [p.data.firstName, p.data.lastName].filter(Boolean).join(' ')]),
  )
  const teacherIds = new Set(teachers.data.records.map((t) => t.data.userId))
  const people: TeacherCandidate[] = users.data.records
    .filter((u) => !isDepartmentAdminId(env, u.recordId))
    .map((u) => ({
      userId: u.recordId,
      name: names.get(u.recordId) || u.data.name || 'Unnamed user',
      email: u.data.email ?? '',
      isTeacher: teacherIds.has(u.recordId),
    }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return { success: true, data: { people } }
}

/**
 * Admin: mark or unmark a user as a teacher. Unmarking stops new section
 * assignments; sections they already teach keep them until changed.
 */
export const teacherSet: ActionHandler<Env> = async ({ userId, params, tools, env }) => {
  if (!(await isAdmin(env, userId))) return fail(ADMIN_ONLY)
  const target = text(params.userId, 200)
  if (!target || typeof params.isTeacher !== 'boolean') return fail('userId and isTeacher are required')
  const user = await tools.get('users', target)
  if (!user.success) return fail('No such user')
  const existing = await tools.query<TeacherRow>('teachers', { where: { userId: target }, limit: 1 })
  if (!existing.success) return fail('Teacher lookup failed')
  const row = existing.data.records[0]
  if (params.isTeacher && !row) {
    const created = await tools.create<TeacherRow>('teachers', { userId: target, designatedAt: Date.now() })
    if (!created.success) return created
  }
  if (!params.isTeacher && row) {
    // A section always keeps a teacher: replace them in their sections first.
    const teaching = await tools.query<MemberRow>('section_members', {
      where: { userId: target, role: 'teacher' },
      limit: 500,
    })
    const count = teaching.success ? teaching.data.records.length : 0
    if (count > 0) return fail(`${STILL_TEACHING} (${count} ${count === 1 ? 'section' : 'sections'})`)
    const removed = await tools.remove('teachers', row.recordId)
    if (!removed.success) return removed
  }
  return { success: true, data: { userId: target, isTeacher: params.isTeacher } }
}

export const orgActions: Record<string, ActionHandler<Env>> = {
  'department-create': departmentCreate,
  'course-create': courseCreate,
  'section-create': sectionCreate,
  'section-assign-teacher': sectionAssignTeacher,
  me,
  'teacher-list': teacherList,
  'teacher-set': teacherSet,
  'section-join': sectionJoin,
  'section-regenerate-join-code': sectionRegenerateJoinCode,
  'section-get': sectionGet,
  'my-sections': mySections,
  'section-members': sectionMembers,
}
