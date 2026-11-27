/**
 * P8: tables through the editor's real schema (TableKit). The classifier in
 * attribution.ts keys on the node names, so they're pinned here.
 */
import { describe, expect, it } from 'vitest'
import { computeReport } from './report'
import { parseWeights } from './config'
import { blockTexts, paragraph, Room, schema, table } from './test-support/group-sim'
import { DUE_AT } from './test-support/scenarios'
import { Replay } from './replay'
import { yDocToProsemirrorJSON } from '@tiptap/y-tiptap'
import type { JSONContent } from '@tiptap/core'

describe('tables (P8)', () => {
  it('uses the node names the classifier depends on', () => {
    for (const name of ['table', 'tableRow', 'tableCell', 'tableHeader']) expect(schema.nodes[name], name).toBeDefined()
  })

  it('classifies table text and table numbers, and weights them per the assignment', () => {
    const room = new Room()
    const a = room.join('a', 1)
    const b = room.join('b', 2)
    a.addBlock(paragraph())
    a.type(0, 'intro')
    b.addBlock(table(['', ''], ['', '']))
    // text blocks: 0 intro | 1–2 header cells | 3–4 body cells
    b.type(1, 'Country')
    b.type(2, 'CO2 (Mt)')
    b.type(3, 'France')
    b.type(4, '1,234.5')
    const r = computeReport({
      rows: room.rows,
      memberIds: ['a', 'b'],
      instructorIds: [],
      dueAt: DUE_AT,
      submittedAt: null,
    })
    const bob = r.perStudent.find((s) => s.userId === 'b')!
    // "CO2 (Mt)" has letters, so it is table text; "1,234.5" is a number.
    expect(bob.survivingByType).toMatchObject({ tableText: 7 + 8 + 6, tableNumeric: 7, prose: 0 })
    expect(bob.weightedSurviving).toBeCloseTo(21 * 1.5 + 7 * 2.0)
    const heavier = computeReport({
      rows: room.rows,
      memberIds: ['a', 'b'],
      instructorIds: [],
      dueAt: DUE_AT,
      submittedAt: null,
      weights: parseWeights('{"tableNumeric":5}'),
    })
    expect(heavier.perStudent.find((s) => s.userId === 'b')!.weightedSurviving).toBeCloseTo(21 * 1.5 + 7 * 5)
  })

  it('replays a table frame by frame', () => {
    const room = new Room()
    const b = room.join('b', 2)
    b.addBlock(table(['', ''], ['', '']))
    room.advance(10_000)
    b.type(3, '42')
    const replay = new Replay(room.rows)
    const last = replay.docAtFrame(replay.frames.length - 1)
    const json = yDocToProsemirrorJSON(last, 'default') as JSONContent
    expect(json.content![0]!.type).toBe('table')
    expect(blockTexts(json)).toEqual(['', '', '', '42'])
    expect(blockTexts(yDocToProsemirrorJSON(replay.docAtFrame(0), 'default') as JSONContent)).toEqual(['', '', '', ''])
  })
})
