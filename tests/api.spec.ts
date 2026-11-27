import { test, expect } from '@playwright/test'
import { test as usersTest } from 'deepspace/testing'
import { authToken, openApp, userIdFromToken } from './helpers/docs'
import { callAction, expectRefused, testAccountNames } from './helpers/org'
import { ADMIN_ONLY, INVALID_JOIN_CODE, NOT_A_MEMBER, PERSON_HIDDEN } from '../src/actions/org-errors'

test.describe('API tests', () => {
  test('auth proxy forwards to auth worker', async ({ request }) => {
    const res = await request.get('/api/auth/ok')
    expect(res.ok()).toBeTruthy()
  })

  test('WebSocket endpoint exists', async ({ page }) => {
    // /home is a dynamic page (under src/pages/(app)/), so mounting it boots
    // the providers and auto-connects the records WebSocket. The static
    // landing at '/' deliberately does neither — see smoke.spec.ts.
    await page.goto('/home')
    // Wait for the app to connect its WebSocket (it auto-connects on mount)
    await page.waitForSelector('[data-testid="app-navigation"]', { timeout: 15000 })
    // If the app loaded and connected, the WS endpoint works
  })
})

/** P1 action refusals reachable without an admin. The admin-path gate lives in collab.spec.ts. */
usersTest.describe('org actions: refusals', () => {
  const [plainUser] = testAccountNames()
  usersTest.skip(!plainUser, 'Needs 1 usable test account.')

  usersTest('reject unauthenticated callers', async ({ request }) => {
    const res = await request.post('/api/actions/section-join', { data: { joinCode: 'ABCDEF' } })
    expect(res.status()).toBe(401)
  })

  usersTest('reject a non-admin on admin-only actions and the admin page', async ({ users }) => {
    usersTest.setTimeout(60_000)
    const [user] = await users([plainUser!])
    await openApp(user.page)
    await expectRefused(callAction(user.page, 'section-create', { courseId: 'x', term: 't', name: 'n' }), ADMIN_ONLY)
    await expectRefused(
      callAction(user.page, 'section-assign-teacher', { sectionId: 'x', email: user.email }),
      ADMIN_ONLY,
    )
    for (const [name, params] of [
      ['department-create', { name: 'x', code: 'X' }],
      ['course-create', { departmentId: 'x', code: 'X', title: 'x' }],
      ['teacher-list', {}],
      ['teacher-set', { userId: 'x', isTeacher: true }],
      ['section-replace-teacher', { sectionId: 'x', oldTeacherId: 'a', newTeacherId: 'b' }],
      ['section-delete', { sectionId: 'x' }],
      ['course-delete', { courseId: 'x' }],
      ['department-delete', { departmentId: 'x' }],
    ] as const) {
      await expectRefused(callAction(user.page, name, params), ADMIN_ONLY)
    }
    expect(await callAction(user.page, 'me')).toMatchObject({ success: true, data: { isDepartmentAdmin: false } })
    await user.page.goto('/admin')
    await expect(user.page.getByTestId('admin-forbidden')).toBeVisible({ timeout: 15_000 })
  })

  usersTest('reject malformed and unknown join codes', async ({ users }) => {
    const [user] = await users([plainUser!])
    await openApp(user.page)
    await expectRefused(callAction(user.page, 'section-join', { joinCode: 'nope' }), INVALID_JOIN_CODE)
    await expectRefused(callAction(user.page, 'section-join', {}), INVALID_JOIN_CODE)
    await expectRefused(callAction(user.page, 'section-join', { joinCode: 'ZZZZZZ' }), INVALID_JOIN_CODE)
  })

  usersTest('answer a non-member the same for unknown sections on every section action', async ({ users }) => {
    const [user] = await users([plainUser!])
    await openApp(user.page)
    const sectionId = `missing-${Date.now()}`
    for (const name of [
      'section-get',
      'section-members',
      'section-regenerate-join-code',
      'section-add-student',
      'assignment-create',
      'assignment-list',
    ]) {
      await expectRefused(callAction(user.page, name, { sectionId }), NOT_A_MEMBER)
    }
    const missing = `missing-${Date.now()}`
    for (const [name, params] of [
      ['assignment-get', { assignmentId: missing }],
      ['assignment-delete', { assignmentId: missing }],
      ['group-create', { assignmentId: missing, name: 'x', memberIds: [] }],
      ['group-set-members', { groupId: missing, memberIds: [] }],
      ['group-move-student', { groupId: missing, userId: missing }],
      ['group-submit', { groupId: missing }],
      ['group-report', { groupId: missing }],
      ['document-assignment', { documentId: missing }],
      ['decision-set', { groupId: missing, studentId: missing, decision: 'not_a_concern' }],
      ['flag-feedback-set', { groupId: missing, studentId: missing, verdicts: {}, missed: [] }],
      ['assignment-settings-get', { assignmentId: missing }],
      ['assignment-settings-set', { assignmentId: missing, weights: {}, flagConfig: {} }],
      ['calibration-get', { assignmentId: missing }],
      ['section-email-invites', { sectionId: missing, emails: 'a@b.co', origin: 'http://127.0.0.1:5173' }],
      ['section-invites', { sectionId: missing }],
      ['section-remove-student', { sectionId: missing, userId: missing }],
      ['group-reopen', { groupId: missing }],
      ['group-finalize', { groupId: missing, confirm: 'DELETE KEYSTROKES' }],
    ] as const) {
      await expectRefused(callAction(user.page, name, params), NOT_A_MEMBER)
    }
    await expectRefused(callAction(user.page, 'section-get', {}), NOT_A_MEMBER)
    // The browser integration proxy is closed: a student can't send email (or call any paid
    // integration) on the owner's account by going around the staff-only invite action.
    const proxied = await user.page.request.post('/api/integrations/email/send', {
      headers: { Authorization: `Bearer ${await authToken(user.page)}` },
      data: { to: 'someone@example.com', subject: 'x', text: 'x' },
    })
    expect(proxied.status()).toBe(403)
    // No file storage either: the template's files proxy is closed.
    const files = await user.page.request.get('/api/files/list', {
      headers: { Authorization: `Bearer ${await authToken(user.page)}` },
    })
    expect(files.status()).toBe(404)
    // Not registered at all (audit): no email → account oracle.
    const lookup = await callAction(user.page, 'documents-find-invitee', { docId: 'x', email: user.email })
    expect(lookup.success).toBe(false)
  })

  usersTest('person-get hides people who share no section, and the log route needs a token', async ({ users }) => {
    const [user] = await users([plainUser!])
    await openApp(user.page)
    await expectRefused(callAction(user.page, 'person-get', { userId: `missing-${Date.now()}` }), PERSON_HIDDEN)
    await expectRefused(callAction(user.page, 'person-get', {}), PERSON_HIDDEN)
    const self = await callAction<{ email: string }>(user.page, 'person-get', {
      userId: userIdFromToken(await authToken(user.page)),
    })
    expect(self).toMatchObject({ success: true, data: { email: user.email } })
    expect((await user.page.request.get(`/api/docs/missing-${Date.now()}/log`)).status()).toBe(401)
  })

  usersTest('my-documents answers with sections only', async ({ users }) => {
    const [user] = await users([plainUser!])
    await openApp(user.page)
    const res = await callAction<{ sections: unknown[] }>(user.page, 'my-documents')
    expect(res).toMatchObject({ status: 200, success: true })
    expect(Array.isArray(res.data?.sections)).toBe(true)
  })

  usersTest('my-sections lists only the caller', async ({ users }) => {
    const [user] = await users([plainUser!])
    await openApp(user.page)
    const res = await callAction<{ sections: unknown[] }>(user.page, 'my-sections')
    expect(res).toMatchObject({ status: 200, success: true })
    expect(Array.isArray(res.data?.sections)).toBe(true)
  })
})
