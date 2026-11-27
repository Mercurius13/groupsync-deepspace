import { readFileSync } from 'node:fs'
import type { Page } from '@playwright/test'
import { test, expect } from 'deepspace/testing'
import { authToken, editorSurface, expectWritable, openApp, userIdFromToken } from './helpers/docs'
import { callAction } from './helpers/org'

const ENABLED = process.env.DEMO_SEED === '1'
const SCALE = Number(process.env.DEMO_SEED_SCALE ?? 1)
const SECTION = process.env.DEMO_SEED_SECTION ?? '001'
const TITLE_SUFFIX = SCALE < 1 ? ' (dry run)' : ''
const MIN = 60_000 * SCALE
const TYPE_DELAY = 90

test.describe('demo seed', () => {
  test.skip(!ENABLED, 'Set DEMO_SEED=1 to write the demo documents.')

  test('demo seed: Lab 200, Lab 218 and Business plan', async ({ users }) => {
    test.setTimeout(150 * MIN + 15 * 60_000)
    const [alice, bob, dave] = await users(['Alice', 'Bob', 'Dave'])
    await Promise.all([alice, bob, dave].map((u) => openApp(u.page)))
    const bobId = userIdFromToken(await authToken(bob.page))
    const daveId = userIdFromToken(await authToken(dave.page))

    const mine = await callAction<{ sections: { sectionId: string; name: string; role: string }[] }>(
      alice.page,
      'my-sections',
    )
    const section = mine.data?.sections.find((s) => s.name === SECTION && s.role === 'teacher')
    expect(section, `Alice must teach a section named "${SECTION}"`).toBeTruthy()
    const sectionId = section!.sectionId
    for (const email of [bob.email, dave.email]) await callAction(alice.page, 'section-add-student', { sectionId, email })

    const t0 = Date.now()
    const at = (minutes: number) => t0 + minutes * MIN
    const waitUntil = async (minutes: number) => {
      const ms = at(minutes) - Date.now()
      if (ms > 0) await bob.page.waitForTimeout(ms)
    }
    const setup = async (title: string, prompt: string, dueMinutes: number) => {
      const a = await callAction<{ assignmentId: string }>(alice.page, 'assignment-create', {
        sectionId,
        title: title + TITLE_SUFFIX,
        prompt: `Demo data: ${prompt}`,
        dueAt: at(dueMinutes),
      })
      expect(a.success, a.error).toBe(true)
      const g = await callAction<{ groupId: string; documentId: string }>(alice.page, 'group-create', {
        assignmentId: a.data!.assignmentId,
        name: 'Group 1',
        memberIds: [bobId, daveId],
      })
      expect(g.success, g.error).toBe(true)
      return g.data!
    }
    const lab200 = await setup('Lab 200: Electrostatics', 'write up the electrostatics lab as a group.', 180)
    const lab218 = await setup('Lab 218: RL Circuits', 'write up the RL circuits lab as a group.', 84)
    const plan = await setup('GroupSync business plan', 'write the business plan as a group.', 180)

    // Phase 0
    await open(bob.page, lab200.documentId)
    await heading(bob.page, 1, 'Lab 200: Electrostatics – Electric Charge and Force (Demo data)')
    await heading(bob.page, 2, 'Introduction')
    await para(
      bob.page,
      'Objective: to understand electrostatic forces by charging insulators, to see conduction and induction, and to place insulators on the triboelectric series.',
    )
    await para(
      bob.page,
      'Conductors have loosely bound electrons that move freely, while insulators hold their electrons tightly. Semiconductors share properties of both, which makes them useful in everyday digital circuits.',
    )

    await open(dave.page, lab200.documentId)
    await heading(dave.page, 2, 'Experimental procedure')
    await para(
      dave.page,
      'We used friction rods made of acrylic, glass and PVC, plastic straws, wool, silk and fur cloths, a pith ball on a clamp, an insulated pivot stand, aluminium cans, a fun fly stick and an LED.',
    )
    await table(dave.page, ['Pair', 'Positive', 'Negative', 'Glass and silk', 'Glass', 'Silk', 'PVC and wool', 'Wool', 'PVC'])
    const CONDUCTION =
      'Charging by conduction needs contact: electrons pass between the objects. Charging by induction needs no contact: a nearby charge pulls opposite charge to the near side, and grounding the far side leaves the object charged.'
    await para(dave.page, CONDUCTION)
    await settle(dave.page)
    await deleteParagraph(dave.page, 'Charging by conduction')
    await caretAfter(dave.page, 'digital circuits.')
    await dave.page.keyboard.press('Enter')
    await dave.page.keyboard.insertText(CONDUCTION)
    await settle(dave.page)

    await open(bob.page, lab218.documentId)
    await heading(bob.page, 1, 'Lab 218: RL Circuits (Demo data)')
    await heading(bob.page, 2, 'Introduction')
    await para(
      bob.page,
      'Objective: use the emf induced across an inductor to study an RL circuit, then measure its time constant and compare it with L/R.',
    )
    await para(
      bob.page,
      'The induced emf opposes any change in current, so the current rises with time constant τ = L/R, and falls the same way when the source is switched off.',
    )

    await open(bob.page, plan.documentId)
    await heading(bob.page, 1, 'GroupSync Business Plan (Demo data)')
    await bob.page.getByTestId('import-docx-input').setInputFiles({
      name: 'business-plan-sections.docx',
      mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      buffer: readFileSync(new URL('./fixtures/business-plan-sections.docx', import.meta.url)),
    })
    await expect(bob.page.getByTestId('import-docx-status')).toContainText('Imported', { timeout: 15_000 })
    await settle(bob.page)

    await open(dave.page, plan.documentId)
    await heading(dave.page, 2, 'Organization & Management')
    await para(
      dave.page,
      'The management team follows a functional structure. The CEO leads strategy and university partnerships, the CTO owns the product and its security, a Head of Product and UX runs the student interface, and a Director of Institutional Sales handles procurement.',
    )
    await settle(dave.page)
    await selectText(dave.page, 'The CEO leads', 'handles procurement.')
    await dave.page.keyboard.press('Backspace')
    await settle(dave.page)
    const FAST = 'GroupSync helps students collaborate, track tasks and stay accountable in every group project they take on.'
    await toEnd(dave.page)
    for (let i = 0; i < 8; i++) {
      await dave.page.keyboard.press('Enter')
      await dave.page.keyboard.insertText(FAST)
      await dave.page.waitForTimeout(300)
    }
    await settle(dave.page)
    await selectText(dave.page, FAST, FAST, { last: true })
    await dave.page.keyboard.press('Backspace')
    await settle(dave.page)

    // Phase 1
    await waitUntil(37)
    await open(bob.page, lab200.documentId)
    await heading(bob.page, 2, 'Analysis')
    await para(
      bob.page,
      'Rubbing charged the rods, which then lifted paper by polarisation. Touching a rod discharged it. Like-charged rods repelled; a charged rod attracted any uncharged object.',
    )
    await settle(bob.page)
    const FRICTION = await paragraphText(bob.page, 'We used friction rods')
    await deleteParagraph(bob.page, 'We used friction rods')
    await toEnd(bob.page)
    await bob.page.keyboard.press('Enter')
    await bob.page.keyboard.insertText(FRICTION)
    await settle(bob.page)

    await open(dave.page, lab200.documentId)
    await selectText(dave.page, ' Semiconductors share', 'digital circuits.')
    await dave.page.keyboard.press('Backspace')
    await heading(dave.page, 2, 'Conclusions')
    await para(
      dave.page,
      'We saw conduction, induction and polarisation, and predicted every outcome. The force fell off with distance, as Coulomb’s law says, and the LED lit briefly when the charged stick touched its negative lead.',
    )
    await settle(dave.page)
    await submit(dave.page, lab200.groupId)

    await open(bob.page, lab218.documentId)
    await heading(bob.page, 2, 'Procedure')
    await para(
      bob.page,
      'We drove the RL circuit with a positive square wave from the 850 Universal Interface and recorded the voltage across the 10 Ω resistor in Capstone, then fitted the decay against time.',
    )
    await heading(bob.page, 2, 'Results')
    await table(bob.page, ['Quantity', 'Charging', 'Discharging', 'τ (s)', '0.00064', '0.00063', 'Error (%)', '1.54', '3.08'])
    await settle(bob.page)

    await open(bob.page, plan.documentId)
    await caretAfter(bob.page, 'GroupSync Business Plan (Demo data)')
    await bob.page.keyboard.press('Enter')
    await heading(bob.page, 2, 'Executive Summary', { here: true })
    await para(
      bob.page,
      'GroupSync is a collaboration platform for student group work: a shared editor with per-person contribution reports and an edit-by-edit replay, so professors can see who did what and settle disputes fairly.',
      { here: true },
    )
    await settle(bob.page)

    // Phase 2
    await waitUntil(74)
    await open(bob.page, lab218.documentId)
    await para(
      bob.page,
      'Theory: τ = L/R = 0.0076 H / 11.7 Ω = 0.00065 s, using the total resistance including the inductor’s own 1.7 Ω.',
    )
    await settle(bob.page)

    await open(bob.page, plan.documentId)
    await para(bob.page, 'Next step: pilot GroupSync with two course sections in the spring term.')
    await settle(bob.page)
    await submit(bob.page, plan.groupId)

    await waitUntil(76)
    await open(dave.page, lab218.documentId)
    await para(dave.page, 'Analysis:')
    await settle(dave.page)
    await dave.page.keyboard.press('Enter')
    await dave.page.keyboard.insertText(
      'To find the time constant experimentally we used a positive square wave to simulate the current turning on and off. From the resistance and the inductance of the circuit the expected time constant is 0.00065 s. From our graphs, the time constant from charging was 0.00064 s and from discharging 0.00063 s, errors of 1.54% and 3.08%. To get accurate results we included the resistance of the inductor in the total resistance; an ideal inductor would have none. We also avoided high currents, which saturate the core and lower L. Since the current needs time to reach its full value, the voltage across an inductor leads the current, the opposite of a capacitor. Conclusion: we verified the RL time constant with under 5% error; the small error comes from fluctuations in the signal generator.',
    )
    await settle(dave.page)

    await waitUntil(85)
    await open(dave.page, lab218.documentId)
    await para(dave.page, 'Typo fixes.')
    await settle(dave.page)
    await submit(bob.page, lab218.groupId)
    await open(dave.page, lab218.documentId)
    await para(dave.page, 'Raw data attached separately.')
    await settle(dave.page)

    for (const [name, g] of Object.entries({ lab200, lab218, plan })) {
      const r = await callAction<{
        perStudent: { userId: string; share: number }[]
        flags: { userId: string; rule: string }[]
      }>(alice.page, 'group-report', { groupId: g.groupId })
      expect(r.success, r.error).toBe(true)
      const who = (id: string) => (id === bobId ? 'Bob' : id === daveId ? 'Dave' : id)
      console.log(
        `[demo-seed] ${name}`,
        JSON.stringify({
          shares: r.data!.perStudent.map((s) => `${who(s.userId)} ${(s.share * 100).toFixed(0)}%`),
          flags: r.data!.flags.map((f) => `${who(f.userId)}: ${f.rule}`),
        }),
      )
    }
  })
})

async function open(page: Page, documentId: string) {
  await page.goto(`/documents/${documentId}`)
  await expectWritable(page, true)
  await page.waitForTimeout(1000)
}

async function settle(page: Page) {
  await page.waitForTimeout(1500)
}

async function toEnd(page: Page) {
  await editorSurface(page).focus()
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End')
}

async function newBlock(page: Page) {
  await toEnd(page)
  const empty = await editorSurface(page).evaluate((el) => {
    const last = el.lastElementChild
    return !!last && last.tagName === 'P' && (last.textContent ?? '') === ''
  })
  if (!empty) await page.keyboard.press('Enter')
}

async function heading(page: Page, level: 1 | 2, text: string, opts: { here?: boolean } = {}) {
  if (!opts.here) await newBlock(page)
  await page.keyboard.type(`${'#'.repeat(level)} `, { delay: TYPE_DELAY })
  await page.keyboard.type(text, { delay: TYPE_DELAY })
}

async function para(page: Page, text: string, opts: { here?: boolean } = {}) {
  if (opts.here) await page.keyboard.press('Enter')
  else await newBlock(page)
  await page.keyboard.type(text, { delay: TYPE_DELAY })
}

async function table(page: Page, cells: string[]) {
  await newBlock(page)
  await page.getByTitle('Insert table').click()
  await expect(editorSurface(page).locator('table').last()).toBeVisible({ timeout: 15_000 })
  for (const [i, cell] of cells.entries()) {
    if (i > 0) await page.keyboard.press('Tab')
    await page.keyboard.type(cell, { delay: TYPE_DELAY })
  }
}

async function paragraphText(page: Page, startsWith: string): Promise<string> {
  return editorSurface(page)
    .locator('p', { hasText: startsWith })
    .first()
    .evaluate((el) => el.textContent ?? '')
}

async function deleteParagraph(page: Page, startsWith: string) {
  const text = await paragraphText(page, startsWith)
  await selectText(page, text, text)
  await page.keyboard.press('Backspace')
  await page.waitForTimeout(300)
  const leftEmpty = await page.evaluate(() => {
    const node = window.getSelection()?.anchorNode
    const el = node instanceof Element ? node : node?.parentElement
    const block = el?.closest('p, h1, h2, h3, td, th')
    return !!block && block.tagName === 'P' && !block.closest('td, th') && (block.textContent ?? '') === ''
  })
  if (leftEmpty) await page.keyboard.press('Backspace')
  await settle(page)
}

async function caretAfter(page: Page, text: string) {
  await placeSelection(page, { from: text, fromEnd: true, to: text, last: false })
}

async function selectText(page: Page, from: string, to: string, opts: { last?: boolean } = {}) {
  await placeSelection(page, { from, fromEnd: false, to, last: opts.last ?? false })
}

async function placeSelection(page: Page, spec: { from: string; fromEnd: boolean; to: string; last: boolean }) {
  await editorSurface(page).focus()
  const ok = await editorSurface(page).evaluate((root, s) => {
    const nodes: Text[] = []
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n as Text)
    const full = nodes.map((n) => n.data).join('')
    const locate = (offset: number): [Text, number] => {
      let acc = 0
      for (const n of nodes) {
        if (offset <= acc + n.data.length) return [n, offset - acc]
        acc += n.data.length
      }
      const last = nodes[nodes.length - 1]!
      return [last, last.data.length]
    }
    const start = full.indexOf(s.from)
    if (start < 0) return false
    const startOffset = s.fromEnd ? start + s.from.length : start
    const toIndex = s.last ? full.lastIndexOf(s.to) : full.indexOf(s.to, start)
    if (toIndex < 0) return false
    const endOffset = s.fromEnd ? startOffset : toIndex + s.to.length
    const [sn, so] = locate(startOffset)
    const [en, eo] = locate(endOffset)
    const range = document.createRange()
    range.setStart(sn, so)
    range.setEnd(en, eo)
    const sel = window.getSelection()!
    sel.removeAllRanges()
    sel.addRange(range)
    return true
  }, spec)
  expect(ok, `text not found: ${spec.from}`).toBe(true)
  await page.waitForTimeout(300)
}

async function submit(page: Page, groupId: string) {
  const res = await callAction(page, 'group-submit', { groupId })
  expect(res.success, res.error).toBe(true)
}
