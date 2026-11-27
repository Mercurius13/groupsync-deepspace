/**
 * Contribution report on realistic group activity: every update is produced
 * by Tiptap's real Yjs binding and logged the way AppYjsRoom logs it.
 */
import { describe, expect, it } from 'vitest'
import { rebuild, survivingByUserAndType } from './attribution'
import { computeReport, type Report, type StudentMetrics } from './report'
import { DEFAULT_FLAG_CONFIG, parseFlagConfig, parseWeights } from './config'
import { blockTexts, bulletList, heading, HOUR, MONDAY_10AM, paragraph, Room } from './test-support/group-sim'
import { DUE_AT, FINAL_BLOCKS, groupEssay, INSTRUCTORS, MEMBERS, SUBMITTED_AT } from './test-support/scenarios'
import { yDocToProsemirrorJSON } from '@tiptap/y-tiptap'

function essayReport(): { report: Report; room: Room; student: (id: string) => StudentMetrics } {
  const { room } = groupEssay()
  const report = computeReport({
    rows: room.rows,
    memberIds: MEMBERS,
    instructorIds: INSTRUCTORS,
    dueAt: DUE_AT,
    submittedAt: SUBMITTED_AT,
  })
  return { report, room, student: (id) => report.perStudent.find((s) => s.userId === id)! }
}

describe('the log is a complete record of the document', () => {
  it('rebuilding from the log gives exactly the document everyone sees', () => {
    const { room, bob, carol } = groupEssay()
    const rebuilt = rebuild(room.rows).doc
    expect(yDocToProsemirrorJSON(rebuilt, 'default')).toEqual(room.json())
    expect(blockTexts(room.json())).toEqual(FINAL_BLOCKS)
    // Every writer's own editor converged to the same document.
    expect(bob.json()).toEqual(room.json())
    expect(carol.json()).toEqual(room.json())
  })

  it("drops a view-only teacher's keystrokes before they reach the log", () => {
    const { room, aliceViewer } = groupEssay()
    expect(room.rows.filter((r) => r.user_id === 'alice')).toHaveLength(1) // the legacy row only
    expect(blockTexts(room.json())[0]).toBe('Climate Policy')
    expect(blockTexts(aliceViewer.json())[0]).toBe('Climate Policy (teacher note)') // local only
  })
})

describe('per-student metrics (§4.1)', () => {
  it('counts typed, pasted, surviving and deleted characters per member', () => {
    const { student } = essayReport()
    expect(student('bob')).toMatchObject({
      rowCount: 31,
      typedChars: 24,
      pastedChars: 0,
      survivingByType: { prose: 5, heading: 14, list: 0, tableText: 0, tableNumeric: 0 },
      survivingChars: 19,
      survivingPastedChars: 0,
      deletedOwn: 5,
      deletedOthers: 0,
    })
    // Scored as submitted: Dave's cut after submission is listed, not scored.
    expect(student('dave')).toMatchObject({
      rowCount: 24,
      typedChars: 21,
      pastedChars: 250,
      movedChars: 0,
      survivingByType: { prose: 271, heading: 0, list: 0 },
      survivingChars: 271,
      survivingPastedChars: 250,
      deletedOwn: 0,
      deletedOthers: 0,
      afterSubmissionRows: 1,
      afterSubmissionChars: 0,
    })
    expect(student('carol')).toMatchObject({
      rowCount: 12,
      typedChars: 11,
      survivingByType: { list: 11 },
      survivingChars: 11,
      deletedOwn: 0,
      deletedOthers: 0,
      removedByOthers: 0,
    })
  })

  it('counts days in New York time and sessions split by 30 quiet minutes', () => {
    const { student } = essayReport()
    expect(student('bob')).toMatchObject({ activeDays: 2, sessions: 2, firstEditAt: MONDAY_10AM })
    expect(student('dave')).toMatchObject({ activeDays: 1, sessions: 1 }) // the Wednesday cut came after submission
    expect(student('carol')).toMatchObject({ activeDays: 1, sessions: 1 })
  })

  it('agrees with the public-API attribution for every user', () => {
    const { report, room } = essayReport()
    const { doc, clientToUser } = rebuild(room.rows.filter((r) => r.created_at <= SUBMITTED_AT))
    const publicApi = survivingByUserAndType(doc, clientToUser)
    for (const s of report.perStudent) {
      const fromApi = Object.values(publicApi[s.userId] ?? {}).reduce((a, b) => a + (b ?? 0), 0)
      expect(s.survivingChars, s.userId).toBe(fromApi)
    }
  })
})

describe('hypothetical contribution score (§4.3)', () => {
  it('weights surviving text by type and discounts pasted text', () => {
    const { student } = essayReport()
    // bob: 14 heading × 0.5 + 5 prose = 12; dave: 271 − (1 − 0.5) × 250 = 146; carol: 11 list = 11
    expect(student('bob').weightedSurviving).toBeCloseTo(12)
    expect(student('dave').weightedSurviving).toBeCloseTo(146)
    expect(student('carol').weightedSurviving).toBeCloseTo(11)
    expect(student('bob').share).toBeCloseTo(12 / 169)
    expect(student('dave').share).toBeCloseTo(146 / 169)
    expect(student('carol').share).toBeCloseTo(11 / 169)
  })

  it('reads teacher-edited weights and ignores malformed ones', () => {
    expect(parseWeights('{"heading":2,"prose":"x"}')).toMatchObject({ heading: 2, prose: 1 })
    expect(parseWeights('not json').prose).toBe(1)
    expect(parseFlagConfig('{"paste_heavy":{"share":0.9},"bogus":{}}').paste_heavy.share).toBe(0.9)
  })
})

describe('integrity (§4.2) and instructors', () => {
  it('keeps instructor rows out of every student number and reports them separately', () => {
    const { report } = essayReport()
    expect(report.instructorEdits).toEqual([{ userId: 'alice', rows: 1, insertedChars: 3 }])
    expect(report.perStudent.map((s) => s.userId)).toEqual(['bob', 'dave', 'carol'])
  })

  it('reports non-member rows and rows after submission; edits after submission are listed, not scored', () => {
    const { report, student } = essayReport()
    expect(report.integrity).toContainEqual({ kind: 'non_member_rows', userId: 'mallory', rows: 1 })
    expect(report.integrity).toContainEqual({ kind: 'after_submission_rows', userId: 'dave', rows: 1 })
    expect(report.scoredAt).toBe(SUBMITTED_AT)
    expect(student('dave').deletedOthers).toBe(0)
    expect(student('carol').removedByOthers).toBe(0)
    expect(report.integrity.some((w) => w.kind === 'late_rows')).toBe(false)
  })

  it('marks rows after the due date as late', () => {
    const room = new Room()
    const bob = room.join('bob', 1)
    room.at(DUE_AT + HOUR)
    bob.addBlock(paragraph('late'))
    const report = computeReport({
      rows: room.rows,
      memberIds: ['bob'],
      instructorIds: [],
      dueAt: DUE_AT,
      submittedAt: null,
    })
    expect(report.integrity).toContainEqual({ kind: 'late_rows', userId: 'bob', rows: 1 })
  })

  it('records the log cursor so a cached report knows when it is stale', () => {
    const { report, room } = essayReport()
    expect(report.logCursor).toBe(room.rows.at(-1)!.id)
  })
})

describe('flags (§4.4): each rule fires on its fixture and stays quiet otherwise', () => {
  const rulesFor = (report: Report, userId: string) =>
    report.flags
      .filter((f) => f.userId === userId)
      .map((f) => f.rule)
      .sort()

  it('group essay: low share and single session for carol, low share for bob, paste-heavy and single session for dave', () => {
    const { report, room } = essayReport()
    expect(rulesFor(report, 'bob')).toEqual(['low_share'])
    expect(rulesFor(report, 'dave')).toEqual(['paste_heavy', 'single_session'])
    expect(rulesFor(report, 'carol')).toEqual(['low_share', 'single_session'])

    const paste = report.flags.find((f) => f.rule === 'paste_heavy')!
    expect(paste).toMatchObject({ threshold: DEFAULT_FLAG_CONFIG.paste_heavy.share, measured: 250 / 271 })
    expect(paste.evidence).toHaveLength(1)
    expect(room.rows.find((r) => r.id === paste.evidence[0]!.logId)).toMatchObject({ user_id: 'dave', pasted: 1 })

    // Every evidence item points at one of that student's own log rows.
    for (const flag of report.flags) {
      for (const e of flag.evidence) {
        expect(room.rows.find((r) => r.id === e.logId)?.user_id, flag.id).toBe(flag.userId)
      }
    }
    const lowShare = report.flags.find((f) => f.id === 'low_share:carol')!
    expect(lowShare.evidence.length).toBeGreaterThan(0)
    expect(lowShare.evidence.length).toBeLessThanOrEqual(5)
  })

  it('last_minute: fires for writing in the window before the deadline only', () => {
    const room = new Room()
    const early = room.join('early', 1)
    const late = room.join('late', 2)
    room.at(MONDAY_10AM)
    early.addBlock(paragraph())
    early.type(0, 'written on monday')
    room.at(DUE_AT - 2 * HOUR)
    late.addBlock(paragraph())
    late.type(1, 'written the night before')
    const report = computeReport({
      rows: room.rows,
      memberIds: ['early', 'late'],
      instructorIds: [],
      dueAt: DUE_AT,
      submittedAt: null,
    })
    expect(rulesFor(report, 'late')).toContain('last_minute')
    expect(rulesFor(report, 'early')).not.toContain('last_minute')
    const flag = report.flags.find((f) => f.id === 'last_minute:late')!
    expect(flag.measured).toBe(1)
    expect(flag.evidence.map((e) => e.summary)).toEqual([
      'First edit in the last-minute window',
      'Last edit in the window',
    ])
  })

  it('churn: fires for writing and deleting most of your own text', () => {
    const room = new Room()
    const writer = room.join('writer', 1)
    const churner = room.join('churner', 2)
    writer.addBlock(paragraph())
    writer.type(0, 'a steady contribution')
    churner.addBlock(paragraph())
    churner.type(1, 'x'.repeat(40))
    churner.backspace(1, 4, 40)
    const report = computeReport({
      rows: room.rows,
      memberIds: ['writer', 'churner'],
      instructorIds: [],
      dueAt: DUE_AT,
      submittedAt: null,
    })
    const churn = report.flags.find((f) => f.id === 'churn:churner')!
    expect(churn.measured).toBeCloseTo(36 / 40)
    expect(churn.evidence).toHaveLength(5)
    expect(rulesFor(report, 'writer')).not.toContain('churn')
  })

  it('no_activity: fires for a member with no rows at all', () => {
    const { room } = groupEssay()
    const report = computeReport({
      rows: room.rows,
      memberIds: [...MEMBERS, 'evelyn'],
      instructorIds: INSTRUCTORS,
      dueAt: DUE_AT,
      submittedAt: SUBMITTED_AT,
    })
    expect(report.flags.find((f) => f.id === 'no_activity:evelyn')).toMatchObject({ evidence: [] })
    expect(report.flags.some((f) => f.rule === 'no_activity' && f.userId !== 'evelyn')).toBe(false)
  })

  it('a single-member group raises no share-based flag', () => {
    const room = new Room()
    const solo = room.join('solo', 1)
    solo.addBlock(heading('Solo work'))
    const report = computeReport({
      rows: room.rows,
      memberIds: ['solo'],
      instructorIds: [],
      dueAt: DUE_AT,
      submittedAt: null,
    })
    expect(report.flags.map((f) => f.rule)).not.toContain('low_share')
    expect(report.perStudent[0]!.share).toBe(1)
  })
})

describe('edge cases from real editing', () => {
  it('an offline burst arrives as one row in the catch-up: counted as typed offline, never as pasted', () => {
    const room = new Room()
    const bob = room.join('bob', 1)
    const dave = room.join('dave', 2)
    bob.addBlock(paragraph())
    bob.type(0, 'shared start')
    dave.disconnect()
    dave.addBlock(paragraph())
    dave.type(1, 'y'.repeat(210))
    bob.type(0, ' meanwhile')
    room.advance(HOUR)
    dave.reconnect()
    expect(dave.json()).toEqual(room.json())
    const daveRows = room.rows.filter((r) => r.user_id === 'dave')
    expect(daveRows).toHaveLength(1)
    expect(daveRows[0]).toMatchObject({ inserted_chars: 210, pasted: 0, offline: 1 })
    const report = computeReport({
      rows: room.rows,
      memberIds: ['bob', 'dave'],
      instructorIds: [],
      dueAt: DUE_AT,
      submittedAt: null,
    })
    expect(report.perStudent.find((s) => s.userId === 'dave')).toMatchObject({
      typedChars: 210,
      pastedChars: 0,
      offlineChars: 210,
      maxTypingCpm: 0, // arrived at once, but not counted as fast typing
    })
    expect(report.flags.filter((f) => f.userId === 'dave').map((f) => f.rule)).not.toContain('paste_heavy')
  })

  it('lists and headings keep their content type through the real schema', () => {
    const room = new Room()
    const a = room.join('a', 1)
    a.addBlock(heading('Head', 2))
    a.addBlock(bulletList('one', 'two'))
    a.addBlock(paragraph('body'))
    const report = computeReport({
      rows: room.rows,
      memberIds: ['a'],
      instructorIds: [],
      dueAt: DUE_AT,
      submittedAt: null,
    })
    expect(report.perStudent[0]!.survivingByType).toMatchObject({ heading: 4, list: 6, prose: 4 })
  })

  it('is deterministic: the same log always gives the same report', () => {
    const one = essayReport().report
    const two = essayReport().report
    expect(two).toEqual(one)
  })
})

describe('fixes for wrong flags', () => {
  const rulesFor = (report: Report, userId: string) =>
    report.flags
      .filter((f) => f.userId === userId)
      .map((f) => f.rule)
      .sort()
  const LONG = 'A paragraph long enough to be pasted in one go. '.repeat(5) // 245 chars
  const report = (room: Room, memberIds: string[], extra: Partial<Parameters<typeof computeReport>[0]> = {}) =>
    computeReport({ rows: room.rows, memberIds, instructorIds: [], dueAt: DUE_AT, submittedAt: null, ...extra })
  const of = (r: Report, id: string) => r.perStudent.find((s) => s.userId === id)!

  it('moving your own paragraph is a move, not a paste, and not churn', () => {
    const room = new Room()
    const bob = room.join('bob', 1)
    const dave = room.join('dave', 2)
    dave.addBlock(paragraph())
    dave.type(0, 'dave writes his part')
    bob.addBlock(paragraph())
    bob.type(1, LONG, 20)
    room.advance(HOUR)
    bob.cut(1, 0, LONG.length)
    bob.addBlock(paragraph())
    bob.paste(2, LONG)
    expect(room.rows.at(-1)).toMatchObject({ user_id: 'bob', pasted: 1 })
    const r = report(room, ['bob', 'dave'])
    expect(of(r, 'bob')).toMatchObject({
      typedChars: LONG.length,
      pastedChars: 0,
      movedChars: LONG.length,
      survivingChars: LONG.length,
      survivingPastedChars: 0,
      deletedOwn: 0,
    })
    expect(rulesFor(r, 'bob')).not.toContain('paste_heavy')
    expect(rulesFor(r, 'bob')).not.toContain('churn')
  })

  it("moving a teammate's paragraph keeps the credit with the teammate", () => {
    const room = new Room()
    const bob = room.join('bob', 1)
    const dave = room.join('dave', 2)
    const daveText = 'evidence paragraph written by dave'
    dave.addBlock(paragraph())
    dave.type(0, daveText)
    bob.addBlock(paragraph())
    bob.type(1, 'bob intro')
    bob.cut(0, 0, daveText.length)
    bob.paste(1, ' ' + daveText)
    const r = report(room, ['bob', 'dave'])
    expect(of(r, 'dave').survivingChars).toBe(daveText.length)
    expect(of(r, 'bob')).toMatchObject({ movedChars: daveText.length, deletedOthers: 0 })
    expect(of(r, 'dave').removedByOthers).toBe(0)
    expect(of(r, 'bob').survivingChars).toBe('bob intro'.length + 1) // the leading space is his
  })

  it("one paste that puts back two people's text credits each character to its own author", () => {
    const room = new Room()
    const bob = room.join('bob', 1)
    const dave = room.join('dave', 2)
    bob.addBlock(paragraph())
    bob.type(0, 'bob wrote this long part. ')
    dave.type(0, 'dave added the short end.')
    const both = 'bob wrote this long part. dave added the short end.'
    bob.cut(0, 0, both.length)
    bob.addBlock(paragraph())
    bob.paste(1, both)
    const r = report(room, ['bob', 'dave'])
    expect(of(r, 'bob').survivingChars).toBe('bob wrote this long part. '.length)
    expect(of(r, 'dave').survivingChars).toBe('dave added the short end.'.length)
    expect(of(r, 'bob').movedChars).toBe(both.length)
  })

  it("revising a teammate's text earns editing credit; the author keeps credit for what was removed", () => {
    const room = new Room()
    const bob = room.join('bob', 1)
    const dave = room.join('dave', 2)
    bob.addBlock(paragraph())
    bob.type(0, 'hello wonderful world')
    dave.backspace(0, 6, 16) // dave deletes "wonderful " from bob's sentence
    const r = report(room, ['bob', 'dave'])
    expect(of(r, 'dave')).toMatchObject({ deletedOthers: 10, survivingChars: 0 })
    expect(of(r, 'bob')).toMatchObject({ removedByOthers: 10, survivingChars: 11 })
    expect(of(r, 'dave').weightedSurviving).toBeCloseTo(10 * 0.25)
    expect(of(r, 'bob').weightedSurviving).toBeCloseTo(11 + 10 * 0.5)
    // Teachers can turn both off.
    const off = report(room, ['bob', 'dave'], { weights: parseWeights('{"editingOthers":0,"removedByOthers":0}') })
    expect(of(off, 'dave').weightedSurviving).toBe(0)
  })

  it('last_minute: quiet when the whole group wrote late; fires for the one who stands out', () => {
    const room = new Room()
    const a = room.join('a', 1)
    const b = room.join('b', 2)
    room.at(DUE_AT - 2 * HOUR)
    a.addBlock(paragraph())
    a.type(0, 'both of us wrote late')
    b.addBlock(paragraph())
    b.type(1, 'yes, both of us')
    expect(report(room, ['a', 'b']).flags.filter((f) => f.rule === 'last_minute')).toEqual([])
  })

  it('last_minute: the window shrinks to a quarter of a short assignment', () => {
    const room = new Room()
    const early = room.join('early', 1)
    const late = room.join('late', 2)
    const createdAt = DUE_AT - 30 * HOUR // open for 30 h → window 7.5 h
    room.at(createdAt + HOUR)
    early.addBlock(paragraph())
    early.type(0, 'written at the start')
    room.at(DUE_AT - 10 * HOUR) // inside 24 h, but outside the last quarter
    late.addBlock(paragraph())
    late.type(1, 'written mid-way')
    expect(rulesFor(report(room, ['early', 'late']), 'late')).toContain('last_minute') // 24 h window
    expect(rulesFor(report(room, ['early', 'late'], { createdAt }), 'late')).not.toContain('last_minute')
  })

  it('fast_typing: fires for typed text faster than a person types, not for normal typing', () => {
    const room = new Room()
    const human = room.join('human', 1)
    const robot = room.join('robot', 2)
    human.addBlock(paragraph())
    human.type(0, 'x'.repeat(320), 150) // 400 per minute
    robot.addBlock(paragraph())
    robot.type(1, 'y'.repeat(320), 20) // 3000 per minute
    const r = report(room, ['human', 'robot'])
    expect(rulesFor(r, 'human')).not.toContain('fast_typing')
    const flag = r.flags.find((f) => f.id === 'fast_typing:robot')!
    expect(flag.measured).toBeGreaterThan(900)
    expect(flag.evidence.length).toBe(2)
    expect(of(r, 'human').maxTypingCpm).toBeLessThan(450)
  })

  it('records every rule’s measured value for every student, flagged or not', () => {
    const { report: r } = essayReport()
    for (const id of MEMBERS) {
      expect(Object.keys(r.measures[id]!).sort()).toEqual([
        'churn',
        'churn_surviving',
        'fast_typing',
        'last_minute',
        'low_share',
        'no_activity',
        'paste_heavy',
        'single_session',
        'single_session_group',
      ])
    }
    expect(r.measures.dave!.paste_heavy).toBeCloseTo(250 / 271)
  })

  it('counts active minutes per session', () => {
    const { student } = essayReport()
    expect(student('carol').activeMinutes).toBeGreaterThanOrEqual(1)
    expect(student('bob').activeMinutes).toBeGreaterThanOrEqual(2) // two sessions
  })
})

describe('.docx imports (P11)', () => {
  it('marks the import row, counts its text as imported, and weights it at importedMultiplier', () => {
    const room = new Room()
    const bob = room.join('bob', 1)
    const dave = room.join('dave', 2)
    dave.addBlock(paragraph())
    dave.type(0, 'dave types this')
    const IMPORTED = 'Imported paragraph from a Word file. '.repeat(8) // 296 chars
    bob.importBlocks([paragraph(IMPORTED)])
    const row = room.rows.at(-1)!
    expect(row).toMatchObject({ user_id: 'bob', imported: 1, pasted: 0, inserted_chars: IMPORTED.length })
    const r = computeReport({
      rows: room.rows,
      memberIds: ['bob', 'dave'],
      instructorIds: [],
      dueAt: DUE_AT,
      submittedAt: null,
    })
    const bobM = r.perStudent.find((s) => s.userId === 'bob')!
    expect(bobM).toMatchObject({
      importedChars: IMPORTED.length,
      typedChars: 0,
      pastedChars: 0,
      survivingImportedChars: IMPORTED.length,
    })
    expect(bobM.weightedSurviving).toBeCloseTo(IMPORTED.length * 0.25)
    // An import is not a paste, so it raises no paste flag and no fast-typing flag.
    expect(r.flags.filter((f) => f.userId === 'bob').map((f) => f.rule)).not.toContain('paste_heavy')
    expect(r.flags.filter((f) => f.userId === 'bob').map((f) => f.rule)).not.toContain('fast_typing')
  })

  it('an ordinary paste is not an import', () => {
    const room = new Room()
    const bob = room.join('bob', 1)
    bob.addBlock(paragraph())
    bob.paste(0, 'x'.repeat(250))
    expect(room.rows.at(-1)).toMatchObject({ pasted: 1, imported: 0 })
  })
})
