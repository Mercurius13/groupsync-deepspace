/**
 * Shared authorization helpers for the org and group actions. Actions run
 * RBAC-off, so these load the caller's role from the records themselves and
 * fail closed on any lookup error.
 */
import type { ActionResult, ActionTools } from 'deepspace/worker'
import type { Env } from '../../worker'
import type { SectionRole } from '../schemas/org-schema'
import { NOT_A_MEMBER, TEACHERS_ONLY } from './org-errors'
import { isDepartmentAdmin } from '../server/department-admin'

export type SectionRow = { courseId: string; term: string; name: string; teacherIds?: string; joinCode: string }
export type MemberRow = { sectionId: string; userId: string; role: SectionRole; joinedAt: number }
export type CourseRow = { departmentId: string; code: string; title: string }
export type DepartmentRow = { name: string; code: string }

export type CallerSectionRole = 'admin' | SectionRole

export function fail(error: string): { success: false; error: string } {
  return { success: false, error }
}

export function text(value: unknown, max = 120): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed && trimmed.length <= max ? trimmed : null
}

/** The department admin: the app owner only (see src/server/department-admin.ts). */
export async function isAdmin(env: Env, userId: string): Promise<boolean> {
  return isDepartmentAdmin(env, userId)
}

export async function findMember(
  tools: ActionTools,
  sectionId: string,
  userId: string,
): Promise<ActionResult<{ recordId: string; data: MemberRow } | null>> {
  const res = await tools.query<MemberRow>('section_members', { where: { sectionId, userId }, limit: 1 })
  if (!res.success) return fail('Membership lookup failed')
  return { success: true, data: res.data.records[0] ?? null }
}

export type SectionAccess =
  { ok: true; sectionId: string; section: SectionRow; role: CallerSectionRole } | { ok: false; error: string }

/**
 * Loads the section and the caller's role in it, and admits only `allowed`.
 * A lookup failure is a refusal, never a pass.
 */
export async function sectionAccess(
  env: Env,
  tools: ActionTools,
  userId: string,
  rawSectionId: unknown,
  allowed: readonly CallerSectionRole[],
): Promise<SectionAccess> {
  const sectionId = text(rawSectionId, 200)
  if (!sectionId) return { ok: false, error: NOT_A_MEMBER }
  const section = await tools.get<SectionRow>('sections', sectionId)
  if (!section.success) return { ok: false, error: NOT_A_MEMBER }

  let role: CallerSectionRole | null = null
  if (await isAdmin(env, userId)) {
    role = 'admin'
  } else {
    const member = await findMember(tools, sectionId, userId)
    if (!member.success) return { ok: false, error: member.error }
    role = member.data?.data.role ?? null
  }
  if (!role) return { ok: false, error: NOT_A_MEMBER }
  if (!allowed.includes(role)) return { ok: false, error: TEACHERS_ONLY }
  return { ok: true, sectionId, section: section.data.record.data, role }
}

/** Runs `write` with fresh codes until one isn't already taken (uniqueOn joinCode). */
