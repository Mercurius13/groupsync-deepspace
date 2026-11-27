/**
 * Multi-user collaboration spec — verifies two users sign in into
 * separate browser contexts and the app distinguishes them.
 *
 * `users(2)` takes any two accounts from your pool, so this spec passes on a
 * fresh app with no setup beyond having two test accounts:
 *   npx deepspace test accounts list
 *   npx deepspace test accounts create --email a@deepspace.test --name "A" --password-stdin
 *
 * Ask for accounts *by name* (`users(['Alice', 'Bob'])`) only when the
 * behaviour under test depends on which identity acts — otherwise naming them
 * couples the spec to one machine's pool.
 *
 * The `users` fixture handles sign-in caching (per-account storageState
 * persisted to `~/.deepspace/playwright-states/`), context creation, and
 * cleanup. No need to manage browser contexts manually.
 */
import type { Page } from '@playwright/test'
import { test, expect, loadAllTestAccounts } from 'deepspace/testing'
import {
  authToken,
  editorSurface,
  expectWritable,
  fetchLog,
  insertedText,
  logRows,
  openApp,
  pushRawUpdate,
  typeAtEnd,
  userIdFromToken,
} from './helpers/docs'
import {
  callAction,
  expectRefused,
  FIXTURE_SECTION_NAME,
  FIXTURE_SKIP,
  fixtureSection,
  hasAccounts,
  P2_ACCOUNTS_SKIP,
  P2_STUDENTS,
  ROLE_ACCOUNTS_SKIP,
  STUDENTS,
  TEACHER,
} from './helpers/org'
import {
  ADMIN_ONLY,
  INVALID_JOIN_CODE,
  TOO_MANY_JOIN_ATTEMPTS,
  GROUP_FINALIZED,
  INVALID_DECISION,
  INVALID_FEEDBACK,
  NOT_A_MEMBER,
  NOT_GROUP_STUDENT,
  NO_VALID_EMAILS,
  NOT_IN_GROUP,
  NOT_SUBMITTED,
  TEACHERS_ONLY,
} from '../src/actions/org-errors'

// A machine that has never created test accounts is the normal state of a
// fresh checkout, and there `users()` throws — turning "you have no pool yet"
// into three red tests about the app, which it is not. Skip the file instead
// and say what creates the pool. The count is of accounts usable HERE: the
// pool is global per developer, but passwords live only on the machine that
// created the account.
const usableTestAccounts = loadAllTestAccounts().length
test.skip(
  usableTestAccounts < 2,
  `Needs 2 usable test accounts, found ${usableTestAccounts}. Create them with ` +
    '`npx deepspace test accounts create --email <name>@deepspace.test --name "<name>" ' +
    '--password-stdin`, or fetch existing pool accounts with `npx deepspace test accounts recover --all`.',
)

test('each browser renders its own signed-in account', async ({ users }) => {
  const [a, b] = await users(2)

  // /home is dynamic (under src/pages/(app)/), so it mounts the nav shell;
  // '/' is the static landing and has no navigation.
  await Promise.all([a.page.goto('/home'), b.page.goto('/home')])

  // Email, not name. The page renders the *session's* `name || email`, while
  // `user.name` here comes from the LOCAL account registry — and the two are
  // not the same fact: a display name is optional, and an account recovered on
  // another machine has none stored locally at all. The email is the credential
  // the context signed in with, so it is the one identity both sides agree on,
  // and asserting it proves the page is showing THIS browser's account.
  // The two accounts are distinct, so two exact matches is also the proof that
  // the contexts are not sharing one session.
  for (const user of [a, b]) {
    await expect(user.page.getByTestId('app-navigation')).toBeVisible({
      timeout: 15_000,
    })

    // The identity chip shows `name || email`. Its text is not predictable, but
    // its presence is: something must be there once the profile has loaded.
    // (It is `hidden sm:inline` in some templates, so assert text, not
    // visibility.)
    await expect(user.page.getByTestId('nav-user-name')).toHaveText(/\S/, {
      timeout: 15_000,
    })

    await user.page.getByRole('button', { name: 'Account menu' }).click()
    await expect(user.page.getByTestId('nav-user-email')).toHaveText(user.email, {
      timeout: 15_000,
    })
  }
})

test('API status page renders loading success and error states', async ({ users }) => {
  const [user] = await users(1)
  let shouldFail = false
  let requestCount = 0

  await user.page.route('**/api/integrations', async (route) => {
    requestCount += 1
    if (shouldFail) {
      await route.fulfill({
        status: 502,
        contentType: 'application/json',
        body: JSON.stringify({ success: false, error: 'Catalog unavailable' }),
      })
      return
    }

    await new Promise((resolve) => setTimeout(resolve, 100))
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        success: true,
        data: { integrations: { openai: {}, wikipedia: {} } },
      }),
    })
  })

  await user.page.goto('/api-status')
  await expect(user.page.getByText('Loading integration catalog...')).toBeVisible()
  await expect(user.page.getByText('Integration catalog ready')).toBeVisible()
  await expect(user.page.getByText('2 integrations available.')).toBeVisible()

  shouldFail = true
  await user.page.getByRole('button', { name: 'Refresh' }).click()
  await expect(user.page.getByText('Catalog unavailable')).toBeVisible()
  await expect(user.page.getByText('Showing the last loaded catalog')).toBeVisible()
  await expect(user.page.getByText('Integration catalog ready')).toBeVisible()

  const urlAfterFailure = user.page.url()
  const requestsAfterFailure = requestCount
  await user.page.getByRole('button', { name: 'Refresh' }).click()
  await expect.poll(() => requestCount).toBeGreaterThan(requestsAfterFailure)
  expect(user.page.url()).toBe(urlAfterFailure)
})

test('API status page shows local retry after first-load API failure', async ({ users }) => {
  const [user] = await users(1)
  let requestCount = 0

  await user.page.route('**/api/integrations', async (route) => {
    requestCount += 1
    await route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({ success: false, error: 'Catalog unavailable' }),
    })
  })

  await user.page.goto('/api-status')
  await expect(user.page.getByText('Loading integration catalog...')).toBeVisible()
  await expect(user.page.getByText('Could not load API data')).toBeVisible()
  await expect(user.page.getByText('Retried 1 time automatically.')).toBeVisible()

  const retryButton = user.page.getByRole('button', { name: 'Retry' })
  await expect(retryButton).toBeVisible()

  const urlAfterFailure = user.page.url()
  const requestsAfterFailure = requestCount
  await retryButton.click()
  await expect.poll(() => requestCount).toBeGreaterThan(requestsAfterFailure)
  expect(user.page.url()).toBe(urlAfterFailure)
})

/**
 * P1 gate, teacher and student side. The admin-only part (creating the
 * section, assigning Alice) is the one-time "Test fixture" setup; see
 * tests/helpers/org.ts.
 */
test.describe('org: teacher and students', () => {
  test.skip(!hasAccounts(TEACHER, ...STUDENTS), ROLE_ACCOUNTS_SKIP)

  test('the teacher runs the fixture section; a student joins by code; roles are enforced', async ({ users }) => {
    test.setTimeout(180_000)
    const [alice, bob] = await users([TEACHER, STUDENTS[0]])
    await Promise.all([openApp(alice.page), openApp(bob.page)])
    const fixture = await fixtureSection(alice.page)
    test.skip(!fixture, FIXTURE_SKIP)
    const { sectionId, joinCode } = fixture!

    // Alice is a regular user the admin marked as a teacher; Bob is neither.
    expect(await callAction(alice.page, 'me')).toMatchObject({ data: { isDepartmentAdmin: false, isTeacher: true } })
    expect(await callAction(bob.page, 'me')).toMatchObject({ data: { isDepartmentAdmin: false, isTeacher: false } })
    await alice.page.goto('/profile')
    await expect(alice.page.getByTestId('profile-role')).toHaveText('Teacher', { timeout: 15_000 })
    await expect(alice.page.getByTestId('app-navigation').getByRole('link', { name: 'Admin' })).toHaveCount(0)
    await expect(
      alice.page.getByTestId('app-navigation').getByRole('link', { name: 'Groups', exact: true }),
    ).toBeVisible()
    const aliceId = userIdFromToken(await authToken(alice.page))
    const bobId = userIdFromToken(await authToken(bob.page))

    // The teacher sees the section and its code, and can't do admin work.
    await alice.page.goto('/sections')
    await alice.page.getByTestId('my-section').filter({ hasText: FIXTURE_SECTION_NAME }).first().click()
    await expect(alice.page.getByTestId('section-role')).toHaveText('teacher', {
      timeout: 15_000,
    })
    await expect(alice.page.getByTestId('section-join-code')).toHaveText(joinCode)
    await expectRefused(
      callAction(alice.page, 'section-create', {
        courseId: 'x',
        term: 't',
        name: 'n',
      }),
      ADMIN_ONLY,
    )
    await expectRefused(
      callAction(alice.page, 'section-assign-teacher', {
        sectionId,
        email: bob.email,
      }),
      ADMIN_ONLY,
    )

    // Bob joins through the UI (idempotent on reruns); the code is normalized.
    await bob.page.goto('/join')
    await bob.page
      .getByLabel('Join code', { exact: true })
      .fill(`${joinCode.slice(0, 3).toLowerCase()}-${joinCode.slice(3).toLowerCase()}`)
    await bob.page.getByRole('button', { name: 'Join' }).click()
    await bob.page.waitForURL(new RegExp(`/sections/${sectionId}$`), {
      timeout: 15_000,
    })
    await expect(bob.page.getByTestId('section-role')).toHaveText('student', {
      timeout: 15_000,
    })
    await expect(bob.page.getByTestId('section-join-code')).toHaveCount(0)

    const asStudent = await callAction<Record<string, unknown>>(bob.page, 'section-get', { sectionId })
    expect(asStudent.success).toBe(true)
    expect(asStudent.data).not.toHaveProperty('joinCode')
    await expectRefused(callAction(bob.page, 'section-members', { sectionId }), TEACHERS_ONLY)
    await expectRefused(callAction(bob.page, 'section-regenerate-join-code', { sectionId }), TEACHERS_ONLY)
    await expectRefused(
      callAction(bob.page, 'section-assign-teacher', {
        sectionId,
        email: bob.email,
      }),
      ADMIN_ONLY,
    )
    expect(await callAction(bob.page, 'section-join', { joinCode })).toMatchObject({
      success: true,
      data: { sectionId, role: 'student', alreadyMember: true },
    })
    // A teacher of the section can't also be added as its student.
    await expectRefused(
      callAction(alice.page, 'section-add-student', {
        sectionId,
        email: alice.email,
      }),
      'That user is a teacher in this section',
    )

    const roster = await callAction<{
      members: { userId: string; role: string }[]
    }>(alice.page, 'section-members', { sectionId })
    expect(roster.data!.members).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ userId: aliceId, role: 'teacher' }),
        expect.objectContaining({ userId: bobId, role: 'student' }),
      ]),
    )

    // Rotating the code retires the old one.
    const rotated = await callAction<{ joinCode: string }>(alice.page, 'section-regenerate-join-code', {
      sectionId,
    })
    expect(rotated.success).toBe(true)
    expect(rotated.data!.joinCode).not.toBe(joinCode)
    await expectRefused(callAction(bob.page, 'section-join', { joinCode }), INVALID_JOIN_CODE)
  })
})

/**
 * P2 gate (CLAUDE.md §2 Access rules): group docs are members-only; the
 * teacher gets nothing before submission and view-only after. Each run makes
 * its own assignment and groups inside the fixture section.
 */
/** One group's card on a staff view, matched by its exact name. */
function groupCard(page: Page, name: string) {
  return page.getByTestId('staff-group').filter({
    has: page.getByTestId('group-name').filter({ hasText: new RegExp(`^${name}$`) }),
  })
}

test.describe('groups and submission', () => {
  test.skip(!hasAccounts(TEACHER, ...STUDENTS, ...P2_STUDENTS), P2_ACCOUNTS_SKIP)

  test('students reach only their own group doc; the teacher is blind before submit, view-only after', async ({
    users,
  }) => {
    test.setTimeout(240_000)
    const [alice, bob, carol, dave, evelyn] = await users([TEACHER, ...STUDENTS, ...P2_STUDENTS])
    await Promise.all([alice, bob, carol, dave, evelyn].map((u) => openApp(u.page)))
    const fixture = await fixtureSection(alice.page)
    test.skip(!fixture, FIXTURE_SKIP)
    const { sectionId } = fixture!

    const aliceToken = await authToken(alice.page)
    const bobToken = await authToken(bob.page)
    const carolToken = await authToken(carol.page)
    const aliceId = userIdFromToken(aliceToken)
    const bobId = userIdFromToken(bobToken)
    const carolId = userIdFromToken(carolToken)
    const daveToken = await authToken(dave.page)
    const daveId = userIdFromToken(daveToken)
    const evelynId = userIdFromToken(await authToken(evelyn.page))

    // The teacher organises everything: students, assignment, groups.
    for (const email of [bob.email, carol.email, dave.email, evelyn.email]) {
      const added = await callAction(alice.page, 'section-add-student', {
        sectionId,
        email,
      })
      expect(added.success, added.error).toBe(true)
    }
    const assignmentTitle = `__test-${Date.now()}__ Essay`
    const assignment = await callAction<{ assignmentId: string }>(alice.page, 'assignment-create', {
      sectionId,
      title: assignmentTitle,
      prompt: 'Demo data: test prompt',
      dueAt: Date.now() + 7 * 24 * 3600_000,
    })
    expect(assignment.success, assignment.error).toBe(true)
    const assignmentId = assignment.data!.assignmentId
    try {
      const createGroup = async (name: string, memberIds: string[]) => {
        const res = await callAction<{ groupId: string; documentId: string }>(alice.page, 'group-create', {
          assignmentId,
          name,
          memberIds,
        })
        expect(res.success, res.error).toBe(true)
        return res.data!
      }
      const g1 = await createGroup('Group 1', [bobId, daveId])
      const g2 = await createGroup('Group 2', [carolId, evelynId])

      // Library: Bob sees his section with only his group's doc, which he can open;
      // Alice sees every group's doc, labelled by group, none openable yet.
      await bob.page.goto('/documents')
      const bobDocs = bob.page
        .getByTestId('library-section')
        .filter({ hasText: FIXTURE_SECTION_NAME })
        .getByTestId('library-doc')
        .filter({ hasText: assignmentTitle })
      await expect(bobDocs).toHaveCount(1, { timeout: 15_000 })
      await expect(bobDocs).toContainText('Group 1')
      await expect(bobDocs.getByRole('link')).toHaveCount(1)
      await alice.page.goto('/documents')
      const aliceDocs = alice.page
        .getByTestId('library-section')
        .filter({ hasText: FIXTURE_SECTION_NAME })
        .getByTestId('library-doc')
        .filter({ hasText: assignmentTitle })
      await expect(aliceDocs).toHaveCount(2, { timeout: 15_000 })
      await expect(aliceDocs.getByRole('link')).toHaveCount(0)
      await expect(aliceDocs.first()).toContainText('Not submitted yet')

      // Names, not ids: Alice sees Bob by his profile name and, on click, his email.
      // (Read-only: the test never renames a real test account.)
      await bob.page.goto('/profile')
      const bobFirstName = bob.page.getByLabel('First name', { exact: true })
      await expect(bobFirstName).not.toHaveValue('', { timeout: 15_000 })
      const bobFullName =
        `${await bobFirstName.inputValue()} ${await bob.page.getByLabel('Last name', { exact: true }).inputValue()}`.trim()
      await alice.page.goto(`/sections/${sectionId}/assignments/${assignmentId}`)
      const bobName = groupCard(alice.page, 'Group 1').getByTestId('person-name').filter({ hasText: bobFullName })
      await expect(bobName).toBeVisible({ timeout: 15_000 })
      await bobName.click()
      await expect(alice.page.getByTestId('person-email')).toHaveText(bob.email, { timeout: 15_000 })
      await alice.page.keyboard.press('Escape')

      // The Groups tab lists this assignment under the fixture section.
      await alice.page.goto('/groups')
      await expect(
        alice.page
          .getByTestId('groups-section')
          .filter({ hasText: FIXTURE_SECTION_NAME })
          .getByRole('link', { name: assignmentTitle }),
      ).toBeVisible({ timeout: 15_000 })

      // Both Group 1 members write its doc; Bob is shut out of Group 2's.
      await bob.page.goto(`/documents/${g1.documentId}`)
      await expectWritable(bob.page, true)
      await typeAtEnd(bob.page, 'bob group text')
      await expect(bob.page.getByTestId('go-to-submission')).toHaveText('Go to submission', { timeout: 15_000 })
      await expectRefused(callAction(carol.page, 'document-assignment', { documentId: g1.documentId }), NOT_IN_GROUP)
      await dave.page.goto(`/documents/${g1.documentId}`)
      await expectWritable(dave.page, true)
      await expect(editorSurface(dave.page)).toContainText('bob group text', {
        timeout: 15_000,
      })
      await typeAtEnd(dave.page, ' DAVE ADDS')
      // Dave also pastes a large block before submission, so the report has a paste flag to review.
      const PASTE = 'Pasted paragraph from somewhere else. '.repeat(7)
      expect(await pushRawUpdate(dave.page, g1.documentId, daveToken, PASTE)).toBe(true)
      expect(await pushRawUpdate(bob.page, g2.documentId, bobToken, 'BOB IN G2')).toBe('rejected')
      expect(
        (await bob.page.request.get(`/ws/yjs/${g2.documentId}?token=${encodeURIComponent(bobToken)}`)).status(),
      ).toBe(403)

      // Before submission the teacher gets nothing, though she created the doc.
      expect(
        (await alice.page.request.get(`/ws/yjs/${g1.documentId}?token=${encodeURIComponent(aliceToken)}`)).status(),
      ).toBe(403)
      expect(await pushRawUpdate(alice.page, g1.documentId, aliceToken, 'TEACHER EARLY')).toBe('rejected')
      expect((await fetchLog(alice.page, g1.documentId, aliceToken)).status()).toBe(403)
      await alice.page.goto(`/sections/${sectionId}/assignments/${assignmentId}`)
      await expect(groupCard(alice.page, 'Group 1')).toContainText('Not submitted', {
        timeout: 15_000,
      })
      await expect(alice.page.getByRole('button', { name: 'View document' })).toHaveCount(0)
      // No report before submission, and never for a student.
      await expectRefused(callAction(alice.page, 'group-report', { groupId: g1.groupId }), NOT_SUBMITTED)
      await expectRefused(callAction(bob.page, 'group-report', { groupId: g1.groupId }), TEACHERS_ONLY)
      // Students never read a group doc's log, even their own.
      expect((await fetchLog(bob.page, g1.documentId, bobToken)).status()).toBe(403)

      // Students can't organise groups or submit someone else's; the teacher can't submit.
      await expectRefused(callAction(bob.page, 'group-submit', { groupId: g2.groupId }), NOT_IN_GROUP)
      await expectRefused(
        callAction(bob.page, 'group-move-student', { groupId: g2.groupId, userId: bobId }),
        TEACHERS_ONLY,
      )
      await expectRefused(callAction(alice.page, 'group-submit', { groupId: g1.groupId }), NOT_IN_GROUP)
      await expectRefused(
        callAction(bob.page, 'group-create', {
          assignmentId,
          name: 'x',
          memberIds: [],
        }),
        TEACHERS_ONLY,
      )
      await expectRefused(
        callAction(bob.page, 'group-set-members', {
          groupId: g1.groupId,
          memberIds: [],
        }),
        TEACHERS_ONLY,
      )
      await expectRefused(
        callAction(bob.page, 'assignment-create', {
          sectionId,
          title: 'x',
          dueAt: Date.now(),
        }),
        TEACHERS_ONLY,
      )
      await expectRefused(
        callAction(bob.page, 'section-add-student', {
          sectionId,
          email: carol.email,
        }),
        TEACHERS_ONLY,
      )
      const bobView = await callAction<{ groups: { groupId: string }[] }>(bob.page, 'assignment-get', {
        assignmentId,
      })
      expect(bobView.data!.groups.map((g) => g.groupId)).toEqual([g1.groupId])

      // Membership rules.
      await expectRefused(
        callAction(alice.page, 'group-create', {
          assignmentId,
          name: 'dup',
          memberIds: [carolId],
        }),
        'A student is already in group "Group 2" for this assignment',
      )
      await expectRefused(
        callAction(alice.page, 'group-set-members', {
          groupId: g1.groupId,
          memberIds: [aliceId],
        }),
        'Every group member must be a student in this section',
      )

      // Bob submits through the UI, reaching the assignment page from his editor.
      bob.page.once('dialog', (d) => void d.accept())
      await bob.page.goto(`/documents/${g1.documentId}`)
      await bob.page.getByTestId('go-to-submission').click()
      await bob.page.waitForURL(new RegExp(`/sections/${sectionId}/assignments/${assignmentId}$`), { timeout: 15_000 })
      await bob.page.getByRole('button', { name: 'Submit' }).click()
      await expect(bob.page.getByTestId('group-status')).toContainText('Submitted', { timeout: 15_000 })

      // After submission: the teacher is view-only, and the log shows only Bob and Dave.
      expect(await pushRawUpdate(alice.page, g1.documentId, aliceToken, 'TEACHER LATE')).toBe(false)
      await alice.page.goto(`/sections/${sectionId}/assignments/${assignmentId}`)
      await groupCard(alice.page, 'Group 1').getByRole('button', { name: 'View document' }).click()
      await alice.page.waitForURL(new RegExp(`/documents/${g1.documentId}$`), {
        timeout: 15_000,
      })
      await expectWritable(alice.page, false)
      await expect(editorSurface(alice.page)).toContainText('bob group text', {
        timeout: 15_000,
      })
      const rows = await logRows(alice.page, g1.documentId, aliceToken)
      expect(new Set(rows.map((r) => r.user_id))).toEqual(new Set([bobId, daveId]))
      const byUser = new Map<string, string>()
      for (const r of rows) byUser.set(r.user_id, (byUser.get(r.user_id) ?? '') + insertedText(r))
      expect(byUser.get(bobId)).toBe('bob group text')
      expect(byUser.get(daveId)).toBe(' DAVE ADDS' + PASTE)
      expect(rows.map(insertedText).join('')).not.toContain('TEACHER')
      for (const r of rows) expect(r.bytes).toBe(Buffer.from(r.update, 'base64').length)
      const afterLast = await alice.page.request.get(`/api/docs/${g1.documentId}/log?after=${rows.at(-1)!.id}`, {
        headers: { Authorization: `Bearer ${aliceToken}` },
      })
      expect(((await afterLast.json()) as { rows: unknown[] }).rows).toEqual([])

      // The report: computed once, then served from the cache while the log is unchanged.
      type ReportData = {
        cached: boolean
        logCursor: number
        perStudent: { userId: string; typedChars: number; afterSubmissionRows: number }[]
        integrity: { kind: string; userId?: string }[]
      }
      const first = await callAction<ReportData>(alice.page, 'group-report', { groupId: g1.groupId })
      expect(first.success, first.error).toBe(true)
      expect(first.data!.logCursor).toBe(rows.at(-1)!.id)
      const typed = Object.fromEntries(first.data!.perStudent.map((s) => [s.userId, s.typedChars]))
      expect(typed).toEqual({ [bobId]: 'bob group text'.length, [daveId]: ' DAVE ADDS'.length })
      const second = await callAction<ReportData>(alice.page, 'group-report', { groupId: g1.groupId })
      expect(second.data).toMatchObject({ cached: true, logCursor: first.data!.logCursor })
      await alice.page.goto(`/sections/${sectionId}/assignments/${assignmentId}`)
      await groupCard(alice.page, 'Group 1').getByRole('button', { name: 'View report' }).click()
      await expect(alice.page.getByTestId('report-row')).toHaveCount(2, { timeout: 15_000 })
      await expect(alice.page.getByTestId('group-report')).toContainText('Hypothetical share')

      // Replay (P4): the teacher watches the doc being built; a deep link lands on that moment.
      await groupCard(alice.page, 'Group 1').getByRole('link', { name: 'Replay', exact: true }).click()
      await alice.page.waitForURL(new RegExp(`/documents/${g1.documentId}/replay`), { timeout: 15_000 })
      const replayDoc = alice.page.getByTestId('replay-document')
      await expect(replayDoc).toContainText('bob group text DAVE ADDS', { timeout: 15_000 })
      const daveFirstAt = rows.find((r) => r.user_id === daveId)!.created_at
      await alice.page.goto(`/documents/${g1.documentId}/replay?t=${daveFirstAt - 1}`)
      await expect(replayDoc).toContainText('bob group text', { timeout: 15_000 })
      await expect(replayDoc).not.toContainText('DAVE')
      await expect(alice.page.getByTestId('replay-now')).toContainText(bobFullName)
      await alice.page.goto(`/documents/${g1.documentId}/replay?t=0`)
      await expect(alice.page.getByTestId('replay-now')).toContainText('Empty page')
      await expect(replayDoc).not.toContainText('bob')
      await alice.page.getByRole('button', { name: '16×' }).click()
      await alice.page.getByTestId('replay-play').click()
      await expect(replayDoc).toContainText('bob group text DAVE ADDS', { timeout: 30_000 })
      await expect(alice.page.getByTestId('replay-play')).toHaveText('Play', { timeout: 15_000 })
      await expect(alice.page).toHaveURL(/[?&]t=\d+/)
      // Staff get a Replay button in the editor header.
      await alice.page.goto(`/documents/${g1.documentId}`)
      await expect(alice.page.getByTestId('open-replay')).toBeVisible({ timeout: 15_000 })
      // Students never get the replay, including their own group's.
      await bob.page.goto(`/documents/${g1.documentId}/replay`)
      await expect(bob.page.getByTestId('replay-error')).toBeVisible({ timeout: 15_000 })
      await expect(bob.page.getByTestId('replay-document')).toHaveCount(0)
      await bob.page.goto(`/documents/${g1.documentId}`)
      await expect(bob.page.getByTestId('go-to-submission')).toBeVisible({ timeout: 15_000 })
      await expect(bob.page.getByTestId('open-replay')).toHaveCount(0)

      // Bob keeps edit access after submitting; Carol is still out.
      await bob.page.goto(`/documents/${g1.documentId}`)
      await expectWritable(bob.page, true)
      expect(await pushRawUpdate(bob.page, g1.documentId, bobToken, 'after submit')).toBe(true)
      // New rows make the cached report stale; the edit is kept and listed as after submission, not scored.
      const third = await callAction<ReportData>(alice.page, 'group-report', { groupId: g1.groupId })
      expect(third.data!.cached).toBe(false)
      expect(third.data!.logCursor).toBeGreaterThan(first.data!.logCursor)
      expect(third.data!.integrity).toContainEqual(
        expect.objectContaining({ kind: 'after_submission_rows', userId: bobId }),
      )
      const bobThird = third.data!.perStudent.find((p) => p.userId === bobId)!
      expect(bobThird).toMatchObject({ typedChars: 'bob group text'.length, afterSubmissionRows: 1 })

      // P5: flags show rule, threshold and measured value, and each links into the replay.
      type Flags = { flags: { id: string; rule: string; userId: string; evidence: { at: number }[] }[] }
      const pasteFlag = (third.data as unknown as Flags).flags.find((f) => f.rule === 'paste_heavy')!
      expect(pasteFlag).toMatchObject({ userId: daveId })
      expect(pasteFlag.evidence.length).toBeGreaterThan(0)
      await alice.page.goto(`/sections/${sectionId}/assignments/${assignmentId}`)
      await groupCard(alice.page, 'Group 1').getByRole('button', { name: 'View report' }).click()
      const flagCard = alice.page.locator('[data-testid="report-flag"][data-rule="paste_heavy"]')
      await expect(flagCard).toContainText('Threshold', { timeout: 15_000 })
      await expect(flagCard).toContainText('Measured')
      await expect(alice.page.getByTestId('group-report')).not.toContainText(/freeloader/i)
      // Every flag card has a replay link.
      const flagCount = await alice.page.getByTestId('report-flag').count()
      await expect(alice.page.getByTestId('flag-replay')).toHaveCount(flagCount)
      await flagCard.getByTestId('evidence-replay').first().click()
      await alice.page.waitForURL(new RegExp(`/documents/${g1.documentId}/replay\\?t=${pasteFlag.evidence[0]!.at}`), {
        timeout: 15_000,
      })
      await expect(alice.page.getByTestId('replay-document')).toContainText('Pasted paragraph', { timeout: 15_000 })
      await expect(alice.page.getByTestId('replay-now')).toContainText(`Dave`)

      // A decision + note persists across reloads; nothing else about the report changes.
      await alice.page.goto(`/sections/${sectionId}/assignments/${assignmentId}`)
      await groupCard(alice.page, 'Group 1').getByRole('button', { name: 'View report' }).click()
      const daveDecision = alice.page.locator(`[data-testid="decision-card"][data-student="${daveId}"]`)
      await daveDecision.getByTestId('decision-select').selectOption('needs_discussion', { timeout: 15_000 })
      await daveDecision.getByTestId('decision-note').fill('Ask Dave where the pasted paragraph came from.')
      await daveDecision.getByTestId('decision-save').click()
      await expect(daveDecision.getByTestId('decision-saved')).toContainText('Needs discussion', { timeout: 15_000 })
      await alice.page.reload()
      await groupCard(alice.page, 'Group 1').getByRole('button', { name: 'View report' }).click()
      await expect(daveDecision.getByTestId('decision-select')).toHaveValue('needs_discussion', { timeout: 15_000 })
      await expect(daveDecision.getByTestId('decision-note')).toHaveValue(
        'Ask Dave where the pasted paragraph came from.',
      )
      type Decided = {
        decisions: { studentId: string; decision: string; flagIds: string[] }[]
        perStudent: { share: number }[]
      }
      const afterDecision = await callAction<Decided>(alice.page, 'group-report', { groupId: g1.groupId })
      expect(afterDecision.data!.decisions).toEqual([
        expect.objectContaining({ studentId: daveId, decision: 'needs_discussion', flagIds: [pasteFlag.id] }),
      ])
      expect(afterDecision.data!.perStudent.map((p) => p.share)).toEqual(
        (third.data as unknown as Decided).perStudent.map((p) => p.share),
      )
      // Decision history: a change keeps the earlier version; clearing keeps both.
      type DecisionData = { decision: string | null; history: { decision: string | null }[] }
      const changed = await callAction<DecisionData>(alice.page, 'decision-set', {
        groupId: g1.groupId,
        studentId: daveId,
        decision: 'not_a_concern',
        note: 'He explained the source.',
      })
      expect(changed.data).toMatchObject({ decision: 'not_a_concern', history: [{ decision: 'needs_discussion' }] })
      const cleared = await callAction<DecisionData>(alice.page, 'decision-set', {
        groupId: g1.groupId,
        studentId: daveId,
        decision: null,
      })
      expect(cleared.data!.decision).toBeNull()
      expect(cleared.data!.history.map((v) => v.decision)).toEqual(['needs_discussion', 'not_a_concern'])
      await expectRefused(
        callAction(alice.page, 'decision-set', { groupId: g1.groupId, studentId: bobId, decision: null }),
        'There is no decision to clear',
      )

      // The Documents page gives staff the same three buttons on a submitted group.
      await alice.page.goto('/documents')
      const aliceG1Row = alice.page
        .getByTestId('library-section')
        .filter({ hasText: FIXTURE_SECTION_NAME })
        .getByTestId('library-doc')
        .filter({ hasText: assignmentTitle })
        .filter({ hasText: 'Group 1' })
      await expect(aliceG1Row.getByRole('button', { name: 'View report' })).toBeVisible({ timeout: 15_000 })
      await expect(aliceG1Row.getByRole('link', { name: 'Replay', exact: true })).toBeVisible()
      await expect(aliceG1Row.getByRole('link', { name: 'View document' })).toBeVisible()
      await aliceG1Row.getByRole('button', { name: 'View report' }).click()
      await expect(aliceG1Row.getByTestId('group-report')).toBeVisible({ timeout: 15_000 })
      await bob.page.goto('/documents')
      await expect(bob.page.getByTestId('library-doc').first()).toBeVisible({ timeout: 15_000 })
      await expect(bob.page.getByRole('link', { name: 'Replay', exact: true })).toHaveCount(0)
      await expect(bob.page.getByRole('button', { name: 'View report' })).toHaveCount(0)
      // Feedback on flags: "Useful" persists; a missed rule can be named; calibration counts both.
      await alice.page.goto(`/sections/${sectionId}/assignments/${assignmentId}`)
      await groupCard(alice.page, 'Group 1').getByRole('button', { name: 'View report' }).click()
      const pasteCard = alice.page.locator('[data-testid="report-flag"][data-rule="paste_heavy"]')
      await pasteCard.getByTestId('flag-useful').click()
      await expect(pasteCard.getByTestId('flag-useful')).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 })
      const missedRes = await callAction(alice.page, 'flag-feedback-set', {
        groupId: g1.groupId,
        studentId: bobId,
        verdicts: {},
        missed: ['fast_typing'],
      })
      expect(missedRes.success, missedRes.error).toBe(true)
      await alice.page.reload()
      await groupCard(alice.page, 'Group 1').getByRole('button', { name: 'View report' }).click()
      await expect(pasteCard.getByTestId('flag-useful')).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 })
      await expectRefused(
        callAction(alice.page, 'flag-feedback-set', {
          groupId: g1.groupId,
          studentId: daveId,
          verdicts: { churn: 'useful' }, // churn didn't fire for Dave
          missed: [],
        }),
        INVALID_FEEDBACK,
      )
      await expectRefused(
        callAction(bob.page, 'flag-feedback-set', { groupId: g1.groupId, studentId: daveId, verdicts: {}, missed: [] }),
        TEACHERS_ONLY,
      )
      type Calib = { feedbackCount: number; calibration: { rule: string; useful: number; missed: number }[] }
      const calib = await callAction<Calib>(alice.page, 'calibration-get', { assignmentId })
      expect(calib.data!.calibration.find((c) => c.rule === 'paste_heavy')).toMatchObject({ useful: 1 })
      expect(calib.data!.calibration.find((c) => c.rule === 'fast_typing')).toMatchObject({ missed: 1 })

      // Settings: raising the paste threshold recomputes the report and the paste flag goes; bad values are refused.
      const raised = await callAction(alice.page, 'assignment-settings-set', {
        assignmentId,
        weights: {},
        flagConfig: { paste_heavy: { share: 0.99 } },
      })
      expect(raised.success, raised.error).toBe(true)
      type R = { cached: boolean; flags: { rule: string }[] }
      const afterSettings = await callAction<R>(alice.page, 'group-report', { groupId: g1.groupId })
      expect(afterSettings.data!.cached).toBe(false)
      expect(afterSettings.data!.flags.map((f) => f.rule)).not.toContain('paste_heavy')
      await expectRefused(
        callAction(alice.page, 'assignment-settings-set', { assignmentId, weights: { prose: -1 }, flagConfig: {} }),
        'Prose: must be between 0 and 5',
      )
      await expectRefused(callAction(bob.page, 'assignment-settings-get', { assignmentId }), TEACHERS_ONLY)
      await expectRefused(callAction(bob.page, 'calibration-get', { assignmentId }), TEACHERS_ONLY)
      await alice.page.goto(`/sections/${sectionId}/assignments/${assignmentId}`)
      await alice.page.getByTestId('report-settings').locator('summary').click()
      await expect(alice.page.getByTestId('setting-paste_heavy-share')).toHaveValue('0.99', { timeout: 15_000 })
      await expect(alice.page.locator('[data-testid="calibration-rule"][data-rule="paste_heavy"]')).toContainText(
        '1 useful',
      )

      // Refusals: students, unsubmitted groups, non-members, made-up decisions.
      const decide = (page: Page, groupId: string, studentId: string, decision: string) =>
        callAction(page, 'decision-set', { groupId, studentId, decision, note: '' })
      await expectRefused(decide(bob.page, g1.groupId, daveId, 'not_a_concern'), TEACHERS_ONLY)
      await expectRefused(decide(dave.page, g1.groupId, daveId, 'not_a_concern'), TEACHERS_ONLY)
      await expectRefused(decide(alice.page, g2.groupId, carolId, 'not_a_concern'), NOT_SUBMITTED)
      await expectRefused(decide(alice.page, g1.groupId, carolId, 'not_a_concern'), NOT_GROUP_STUDENT)
      await expectRefused(decide(alice.page, g1.groupId, daveId, 'freeloader'), INVALID_DECISION)
      expect(await pushRawUpdate(carol.page, g1.documentId, carolToken, 'CAROL')).toBe('rejected')

      // Reorganise in the UI: move Carol from Group 2 into Group 1, then remove Bob.
      await alice.page.goto(`/sections/${sectionId}/assignments/${assignmentId}`)
      await groupCard(alice.page, 'Group 2')
        .getByTestId('group-member')
        .first()
        .getByRole('combobox')
        .selectOption({ label: 'Group 1' })
      await expect(groupCard(alice.page, 'Group 1').getByTestId('group-member')).toHaveCount(3, {
        timeout: 15_000,
      })
      await expect(groupCard(alice.page, 'Group 2').getByTestId('group-member')).toHaveCount(1)
      expect(await pushRawUpdate(carol.page, g1.documentId, carolToken, 'carol joined')).toBe(true)
      await groupCard(alice.page, 'Group 1')
        .getByTestId('group-member')
        .filter({ hasText: bobFullName })
        .getByRole('combobox')
        .selectOption({ label: 'Remove from group' })
      await expect(groupCard(alice.page, 'Group 1').getByTestId('group-member')).toHaveCount(2, {
        timeout: 15_000,
      })
      expect(await pushRawUpdate(bob.page, g1.documentId, bobToken, 'BOB REMOVED')).toBe('rejected')
      expect(await pushRawUpdate(dave.page, g1.documentId, daveToken, 'dave stays')).toBe(true)

      // Snapshot: membership changed after submission (Carol in, Bob out), but the report still scores
      // the group as submitted: Bob and Dave.
      type Scored = { perStudent: { userId: string }[]; integrity: { kind: string; userId?: string }[] }
      const snap = await callAction<Scored>(alice.page, 'group-report', { groupId: g1.groupId })
      expect(snap.data!.perStudent.map((p) => p.userId).sort()).toEqual([bobId, daveId].sort())

      // Reopen (staff only): teachers lose access until the group resubmits; the new snapshot
      // (Dave + Carol) no longer scores Bob, and his text counts for nobody.
      await expectRefused(callAction(dave.page, 'group-reopen', { groupId: g1.groupId }), TEACHERS_ONLY)
      expect((await callAction(alice.page, 'group-reopen', { groupId: g1.groupId })).success).toBe(true)
      await expectRefused(callAction(alice.page, 'group-report', { groupId: g1.groupId }), NOT_SUBMITTED)
      expect((await callAction(dave.page, 'group-submit', { groupId: g1.groupId })).success).toBe(true)
      const resubmitted = await callAction<Scored>(alice.page, 'group-report', { groupId: g1.groupId })
      expect(resubmitted.data!.perStudent.map((p) => p.userId).sort()).toEqual([carolId, daveId].sort())
      expect(resubmitted.data!.integrity).toContainEqual(
        expect.objectContaining({ kind: 'non_member_rows', userId: bobId }),
      )
      await alice.page.goto(`/sections/${sectionId}/assignments/${assignmentId}`)
      await expect(groupCard(alice.page, 'Group 1').getByTestId('group-status')).toContainText('reopened 1×', {
        timeout: 15_000,
      })

      // Finalise (DANGER): needs the phrase; then the keystroke log is gone, the report is frozen,
      // the doc is read-only even for members, and nothing can be reopened or reorganised.
      await expectRefused(
        callAction(alice.page, 'group-finalize', { groupId: g1.groupId, confirm: 'yes' }),
        'Type DELETE KEYSTROKES to confirm',
      )
      await expectRefused(
        callAction(dave.page, 'group-finalize', { groupId: g1.groupId, confirm: 'DELETE KEYSTROKES' }),
        TEACHERS_ONLY,
      )
      const final = await callAction<{ deletedRows: number }>(alice.page, 'group-finalize', {
        groupId: g1.groupId,
        confirm: 'DELETE KEYSTROKES',
      })
      expect(final.success, final.error).toBe(true)
      expect(final.data!.deletedRows).toBeGreaterThan(0)
      expect(await logRows(alice.page, g1.documentId, aliceToken)).toEqual([])
      const frozen = await callAction<Scored & { finalizedAt: number }>(alice.page, 'group-report', {
        groupId: g1.groupId,
      })
      expect(frozen.data!.perStudent.map((p) => p.userId).sort()).toEqual([carolId, daveId].sort())
      expect(frozen.data!.finalizedAt).toBeGreaterThan(0)
      expect(await pushRawUpdate(dave.page, g1.documentId, daveToken, 'after final')).toBe(false)
      await expectRefused(callAction(alice.page, 'group-reopen', { groupId: g1.groupId }), GROUP_FINALIZED)
      await expectRefused(
        callAction(alice.page, 'group-set-members', { groupId: g1.groupId, memberIds: [daveId] }),
        GROUP_FINALIZED,
      )
      await alice.page.goto(`/documents/${g1.documentId}/replay`)
      await expect(alice.page.getByTestId('replay-empty')).toContainText('finalised', { timeout: 15_000 })

      // Remove a student from the section (staff only): out of its groups too. Re-added at once.
      await expectRefused(
        callAction(bob.page, 'section-remove-student', { sectionId, userId: evelynId }),
        TEACHERS_ONLY,
      )
      const out = await callAction<{ leftGroups: number }>(alice.page, 'section-remove-student', {
        sectionId,
        userId: evelynId,
      })
      expect(out.success, out.error).toBe(true)
      expect(out.data!.leftGroups).toBe(1) // Group 2
      const g2After = await callAction<{ groups: { groupId: string; memberIds: string[] }[] }>(
        alice.page,
        'assignment-get',
        { assignmentId },
      )
      expect(g2After.data!.groups.find((g) => g.groupId === g2.groupId)!.memberIds).not.toContain(evelynId)
      expect((await callAction(alice.page, 'section-add-student', { sectionId, email: evelyn.email })).success).toBe(
        true,
      )

      // Students can't delete an assignment; the teacher's cleanup below can.
      await expectRefused(callAction(bob.page, 'assignment-delete', { assignmentId }), TEACHERS_ONLY)
    } finally {
      // Leave nothing behind in the fixture section, unless asked to keep the
      // run for a manual look (KEEP_TEST_DATA=1): its assignment, submitted
      // Group 1, report, replay and decision stay in "Test fixture".
      if (process.env.KEEP_TEST_DATA === '1') {
        console.log(`KEEP_TEST_DATA: kept /sections/${sectionId}/assignments/${assignmentId}`)
      } else {
        const cleanup = await callAction(alice.page, 'assignment-delete', {
          assignmentId,
        })
        expect(cleanup.success, cleanup.error).toBe(true)
      }
    }
  })
})

test.describe('tables (P8)', () => {
  test('a student builds a table in the editor; numbers count as table numbers; the replay shows it', async ({
    users,
  }) => {
    test.setTimeout(180_000)
    const [alice, bob, dave] = await users([TEACHER, STUDENTS[0], P2_STUDENTS[0]])
    await Promise.all([alice, bob, dave].map((u) => openApp(u.page)))
    const fixture = await fixtureSection(alice.page)
    test.skip(!fixture, FIXTURE_SKIP)
    const { sectionId } = fixture!
    const bobId = userIdFromToken(await authToken(bob.page))
    const daveId = userIdFromToken(await authToken(dave.page))
    for (const email of [bob.email, dave.email]) {
      const added = await callAction(alice.page, 'section-add-student', { sectionId, email })
      expect(added.success, added.error).toBe(true)
    }
    const created = await callAction<{ assignmentId: string }>(alice.page, 'assignment-create', {
      sectionId,
      title: `__test-${Date.now()}__ Tables`,
      prompt: 'Demo data: table test',
      dueAt: Date.now() + 7 * 24 * 3600_000,
    })
    expect(created.success, created.error).toBe(true)
    const assignmentId = created.data!.assignmentId
    try {
      const g = await callAction<{ groupId: string; documentId: string }>(alice.page, 'group-create', {
        assignmentId,
        name: 'Group T',
        memberIds: [bobId, daveId],
      })
      expect(g.success, g.error).toBe(true)
      const { groupId, documentId } = g.data!

      await bob.page.goto(`/documents/${documentId}`)
      await expectWritable(bob.page, true)
      await typeAtEnd(bob.page, 'Results')
      await bob.page.getByTitle('Insert table').click()
      await expect(editorSurface(bob.page).locator('table')).toBeVisible({ timeout: 15_000 })
      // The cursor starts in the first header cell; Tab moves to the next cell.
      for (const [i, cell] of ['Country', 'CO2 (Mt)', 'Total', 'France', '1234', 'n/a'].entries()) {
        if (i > 0) await bob.page.keyboard.press('Tab')
        await bob.page.keyboard.type(cell, { delay: 20 })
      }
      await expect(editorSurface(bob.page).locator('td', { hasText: '1234' })).toBeVisible()
      await bob.page.waitForTimeout(1500) // let the last keystrokes reach the room
      const submitted = await callAction(bob.page, 'group-submit', { groupId })
      expect(submitted.success, submitted.error).toBe(true)

      type R = { perStudent: { userId: string; survivingByType: Record<string, number> }[] }
      const report = await callAction<R>(alice.page, 'group-report', { groupId })
      expect(report.success, report.error).toBe(true)
      const bobTypes = report.data!.perStudent.find((p) => p.userId === bobId)!.survivingByType
      expect(bobTypes).toMatchObject({ prose: 'Results'.length, tableNumeric: 4 })
      expect(bobTypes.tableText).toBe('Country'.length + 'CO2 (Mt)'.length + 'Total'.length + 'France'.length + 3)

      await alice.page.goto(`/documents/${documentId}`)
      await expect(editorSurface(alice.page).locator('table')).toBeVisible({ timeout: 15_000 })
      await alice.page.goto(`/documents/${documentId}/replay`)
      await expect(alice.page.getByTestId('replay-document').locator('td', { hasText: '1234' })).toBeVisible({
        timeout: 15_000,
      })
    } finally {
      const cleanup = await callAction(alice.page, 'assignment-delete', { assignmentId })
      expect(cleanup.success, cleanup.error).toBe(true)
    }
  })
})

test.describe('join-code email invites (P10)', () => {
  test('only the section teacher can send; bad input is refused; addresses are never shown back', async ({ users }) => {
    const [alice, bob] = await users([TEACHER, STUDENTS[0]])
    await Promise.all([alice, bob].map((u) => openApp(u.page)))
    const fixture = await fixtureSection(alice.page)
    test.skip(!fixture, FIXTURE_SKIP)
    const { sectionId } = fixture!
    const added = await callAction(alice.page, 'section-add-student', { sectionId, email: bob.email })
    expect(added.success, added.error).toBe(true)
    const origin = new URL(alice.page.url()).origin
    const send = (page: Page, emails: string, o = origin) =>
      callAction<{ sent: number; invalid: string[] }>(page, 'section-email-invites', { sectionId, emails, origin: o })

    await expectRefused(send(bob.page, 'someone@example.com'), TEACHERS_ONLY)
    await expectRefused(send(alice.page, 'not an address, also-bad'), NO_VALID_EMAILS)
    await expectRefused(
      send(alice.page, 'someone@example.com', 'https://evil.example.com'),
      'origin must be this app’s address',
    )
    const tooMany = Array.from({ length: 51 }, (_, i) => `s${i}@example.com`).join(',')
    await expectRefused(send(alice.page, tooMany), 'At most 50 addresses per send')

    // The form is on the section page for the teacher only.
    await alice.page.goto(`/sections/${sectionId}`)
    await expect(alice.page.getByTestId('email-invites')).toBeVisible({ timeout: 15_000 })
    await bob.page.goto(`/sections/${sectionId}`)
    await expect(bob.page.getByTestId('section-title')).toBeVisible({ timeout: 15_000 })
    await expect(bob.page.getByTestId('email-invites')).toHaveCount(0)

    await expectRefused(callAction(bob.page, 'section-invites', { sectionId }), TEACHERS_ONLY)
    expect((await callAction(alice.page, 'section-invites', { sectionId })).success).toBe(true)

    if (process.env.RUN_EMAIL === '1') {
      // A real send (billed to the owner) to the test accounts' own addresses.
      const r = await send(alice.page, bob.email)
      expect(r.success, r.error).toBe(true)
      expect(r.data).toMatchObject({ sent: 1, invalid: [] })
      expect(JSON.stringify(r.data)).not.toContain(bob.email) // the send response never echoes addresses
      // The staff-only list shows the address, and that Bob has joined.
      const list = await callAction<{ invites: { email: string; joined: boolean }[] }>(alice.page, 'section-invites', {
        sectionId,
      })
      expect(list.data!.invites).toContainEqual(
        expect.objectContaining({ email: bob.email.toLowerCase(), joined: true }),
      )
    }
  })
})

/** A minimal real .docx (Office Open XML) with the given paragraphs. */
async function makeDocx(paragraphs: string[]): Promise<Buffer> {
  const { default: JSZip } = await import('jszip')
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
  )
  zip.file(
    '_rels/.rels',
    '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
  )
  const body = paragraphs.map((p) => `<w:p><w:r><w:t xml:space="preserve">${p}</w:t></w:r></w:p>`).join('')
  zip.file(
    'word/document.xml',
    `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  )
  return zip.generateAsync({ type: 'nodebuffer' })
}

test.describe('.docx import (P11)', () => {
  test('a student imports a Word file; it is one logged update marked imported and credited as imported', async ({
    users,
  }) => {
    test.setTimeout(180_000)
    const [alice, bob, dave] = await users([TEACHER, STUDENTS[0], P2_STUDENTS[0]])
    await Promise.all([alice, bob, dave].map((u) => openApp(u.page)))
    const fixture = await fixtureSection(alice.page)
    test.skip(!fixture, FIXTURE_SKIP)
    const { sectionId } = fixture!
    const aliceToken = await authToken(alice.page)
    const bobId = userIdFromToken(await authToken(bob.page))
    const daveId = userIdFromToken(await authToken(dave.page))
    for (const email of [bob.email, dave.email]) {
      const added = await callAction(alice.page, 'section-add-student', { sectionId, email })
      expect(added.success, added.error).toBe(true)
    }
    const created = await callAction<{ assignmentId: string }>(alice.page, 'assignment-create', {
      sectionId,
      title: `__test-${Date.now()}__ Import`,
      prompt: 'Demo data: import test',
      dueAt: Date.now() + 7 * 24 * 3600_000,
    })
    expect(created.success, created.error).toBe(true)
    const assignmentId = created.data!.assignmentId
    try {
      const g = await callAction<{ groupId: string; documentId: string }>(alice.page, 'group-create', {
        assignmentId,
        name: 'Group I',
        memberIds: [bobId, daveId],
      })
      expect(g.success, g.error).toBe(true)
      const { groupId, documentId } = g.data!

      await bob.page.goto(`/documents/${documentId}`)
      await expectWritable(bob.page, true)
      await typeAtEnd(bob.page, 'typed first')
      const paragraphs = ['Imported heading line', 'Imported body text from a Word document, demo data.']
      await bob.page.getByTestId('import-docx-input').setInputFiles({
        name: 'essay.docx',
        mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        buffer: await makeDocx(paragraphs),
      })
      await expect(bob.page.getByTestId('import-docx-status')).toContainText('Imported', { timeout: 15_000 })
      await expect(editorSurface(bob.page)).toContainText(paragraphs[1]!)
      await bob.page.waitForTimeout(1500)
      // An offline burst (delivered in the reconnect catch-up) is logged as offline, never as pasted.
      const OFFLINE = 'Typed on the train with no signal, delivered on reconnect. '.repeat(4)
      expect(await pushRawUpdate(bob.page, documentId, await authToken(bob.page), OFFLINE, { catchUp: true })).toBe(
        true,
      )
      expect((await callAction(bob.page, 'group-submit', { groupId })).success).toBe(true)

      // The log: exactly one imported row, by Bob, holding all the imported text.
      const rows = await logRows(alice.page, documentId, aliceToken)
      const imported = rows.filter((r) => (r as unknown as { imported: number }).imported === 1)
      expect(imported).toHaveLength(1)
      expect(imported[0]!.user_id).toBe(bobId)
      expect(insertedText(imported[0]!)).toBe(paragraphs.join(''))
      expect(imported[0]!.pasted).toBe(0)
      const offline = rows.filter((r) => (r as unknown as { offline: number }).offline === 1)
      expect(offline).toHaveLength(1)
      expect(offline[0]).toMatchObject({ user_id: bobId, pasted: 0, inserted_chars: OFFLINE.length })

      type R = {
        perStudent: { userId: string; typedChars: number; importedChars: number; survivingImportedChars: number }[]
      }
      const report = await callAction<R>(alice.page, 'group-report', { groupId })
      expect(report.data!.perStudent.find((p) => p.userId === bobId)).toMatchObject({
        typedChars: 'typed first'.length + OFFLINE.length,
        importedChars: paragraphs.join('').length,
        survivingImportedChars: paragraphs.join('').length,
      })
      // Staff are view-only: no import button for the teacher.
      await alice.page.goto(`/documents/${documentId}`)
      await expectWritable(alice.page, false)
      await expect(alice.page.getByTestId('import-docx')).toHaveCount(0)
    } finally {
      const cleanup = await callAction(alice.page, 'assignment-delete', { assignmentId })
      expect(cleanup.success, cleanup.error).toBe(true)
    }
  })
})

test.describe('join-code lockout', () => {
  test('5 wrong codes in 10 minutes lock joining, even with the right code', async ({ users }) => {
    // Evelyn: no other test joins by code as her, so her 10-minute lock can't break another test.
    const [alice, evelyn] = await users([TEACHER, P2_STUDENTS[1]])
    await Promise.all([alice, evelyn].map((u) => openApp(u.page)))
    const fixture = await fixtureSection(alice.page)
    test.skip(!fixture, FIXTURE_SKIP)
    let last: { success: boolean; error?: string } = { success: true }
    for (let i = 0; i < 6; i++) {
      last = await callAction(evelyn.page, 'section-join', { joinCode: 'ZZZZZZ' })
      expect(last.success).toBe(false)
      if (last.error?.startsWith(TOO_MANY_JOIN_ATTEMPTS)) break
    }
    expect(last.error).toMatch(new RegExp(`^${TOO_MANY_JOIN_ATTEMPTS} Try again in \\d+ min\\.$`))
    const right = await callAction(evelyn.page, 'section-join', { joinCode: fixture!.joinCode })
    expect(right.error ?? '').toMatch(new RegExp(`^${TOO_MANY_JOIN_ATTEMPTS}`))
  })
})
