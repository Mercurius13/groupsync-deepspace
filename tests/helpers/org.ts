/**
 * Helpers for the org and group specs.
 *
 * Roles are fixed by account name: Jason (the app owner, not a test account)
 * is the only admin; Alice is a teacher; Bob and Carol are students; Dave
 * and Evelyn are the P2 students who partner them in groups. The fixture can't sign
 * in as Jason, so the admin-only steps — marking Alice as a teacher, and a
 * section named "Test fixture" with Alice assigned — are done once by hand
 * on /admin. Everything
 * else each run creates for itself.
 */
import type { Page } from '@playwright/test'
import { expect, loadAllTestAccounts } from 'deepspace/testing'
import { authToken } from './docs'

export const TEACHER = 'Alice'
export const STUDENTS = ['Bob', 'Carol'] as const
export const P2_STUDENTS = ['Dave', 'Evelyn'] as const
export const FIXTURE_SECTION_NAME = 'Test fixture'

/** Names of usable test accounts, oldest first. */
export function testAccountNames(): string[] {
  return loadAllTestAccounts()
    .filter((a) => a.name)
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0))
    .map((a) => a.name!)
}

export function hasAccounts(...names: string[]): boolean {
  const available = new Set(testAccountNames())
  return names.every((n) => available.has(n))
}

export const ROLE_ACCOUNTS_SKIP =
  'Needs test accounts named Alice (teacher), Bob and Carol (students): npx deepspace test accounts create.'

export const P2_ACCOUNTS_SKIP =
  'Needs test accounts named Alice, Bob, Carol, Dave and Evelyn: npx deepspace test accounts create.'

export const FIXTURE_SKIP =
  'One-time setup by the department admin on /admin: mark the Alice test account as a teacher, ' +
  `create a section named "${FIXTURE_SECTION_NAME}", and assign Alice to it.`

export interface ActionResponse<T = unknown> {
  status: number
  success: boolean
  data?: T
  error?: string
}

export async function callAction<T = unknown>(
  page: Page,
  name: string,
  params: Record<string, unknown> = {},
  token?: string | null,
): Promise<ActionResponse<T>> {
  const bearer = token === undefined ? await authToken(page) : token
  const res = await page.request.post(`/api/actions/${name}`, {
    headers: bearer ? { Authorization: `Bearer ${bearer}` } : {},
    data: params,
  })
  const body = (await res.json().catch(() => ({}))) as { success?: boolean; data?: T; error?: string }
  return { status: res.status(), success: body.success === true, data: body.data, error: body.error }
}

export async function expectRefused(response: Promise<ActionResponse>, error: string) {
  const res = await response
  expect(res, `expected refusal "${error}"`).toMatchObject({ status: 200, success: false, error })
}

export interface FixtureSection {
  sectionId: string
  joinCode: string
}

/** The "Test fixture" section the teacher teaches, or null if it hasn't been set up. */
export async function fixtureSection(teacherPage: Page): Promise<FixtureSection | null> {
  const mine = await callAction<{ sections: { sectionId: string; name: string; role: string }[] }>(
    teacherPage,
    'my-sections',
  )
  const section = mine.data?.sections.find((s) => s.name === FIXTURE_SECTION_NAME && s.role === 'teacher')
  if (!section) return null
  const details = await callAction<{ joinCode?: string }>(teacherPage, 'section-get', {
    sectionId: section.sectionId,
  })
  expect(details.data?.joinCode, 'the teacher should see the join code').toBeTruthy()
  return { sectionId: section.sectionId, joinCode: details.data!.joinCode! }
}
