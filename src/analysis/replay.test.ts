/**
 * Replay (P4 player model): from the log alone, a teacher can watch the
 * document being built from an empty page, frame by frame, and every frame
 * is a document the real editor can render.
 */
import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { yDocToProsemirrorJSON } from '@tiptap/y-tiptap'
import type { JSONContent } from '@tiptap/core'
import { buildFrames, MAX_REPLAY_MS, playbackPlan, Replay, ReplayCursor } from './replay'
import { blockTexts, DAY, HOUR, MONDAY_10AM, paragraph, Room, schema } from './test-support/group-sim'
import { FINAL_BLOCKS, groupEssay, PASTED } from './test-support/scenarios'

const json = (doc: Y.Doc) => yDocToProsemirrorJSON(doc, 'default') as JSONContent
const texts = (doc: Y.Doc) => blockTexts(json(doc))

describe('frames', () => {
  it('groups each burst of typing by one person into one frame', () => {
    const { room } = groupEssay()
    const frames = buildFrames(room.rows)
    expect(frames.map((f) => f.userId)).toEqual([
      'bob', // heading + "Climate Policy" + paragraph + "Bob intro." — keystrokes 150 ms apart
      'alice', // legacy "[T]"
      'dave', // "Dave writes evidence." + paste
      'carol', // list + "Carol point"
      'bob', // backspaces
      'mallory',
      'dave', // the cut
    ])
    expect(frames.reduce((n, f) => n + f.rows.length, 0)).toBe(room.rows.length)
    expect(frames[0]!.rows).toHaveLength(26)
    for (const f of frames) expect(f.firstLogId).toBeLessThanOrEqual(f.lastLogId)
  })

  it('starts a new frame after a 2 s pause or when someone else types', () => {
    const room = new Room()
    const a = room.join('a', 1)
    const b = room.join('b', 2)
    a.addBlock(paragraph())
    a.type(0, 'ab', 500)
    room.advance(2500)
    a.type(0, 'c', 100)
    b.type(0, 'd', 100)
    expect(buildFrames(room.rows).map((f) => [f.userId, f.rows.length])).toEqual([
      ['a', 3],
      ['a', 1],
      ['b', 1],
    ])
  })
})

describe('playing from scratch', () => {
  it('starts from an empty page and ends on the final document', () => {
    const { room } = groupEssay()
    const replay = new Replay(room.rows)
    expect(texts(replay.docAtFrame(-1))).toEqual([])
    expect(json(replay.docAtFrame(replay.frames.length - 1))).toEqual(room.json())
    expect(texts(replay.docAtFrame(replay.frames.length - 1))).toEqual(FINAL_BLOCKS)
  })

  it('shows the document as it was after each person’s turn', () => {
    const { room } = groupEssay()
    const replay = new Replay(room.rows)
    expect(texts(replay.docAtFrame(0))).toEqual(['Climate Policy', 'Bob intro.'])
    expect(texts(replay.docAtFrame(2))).toEqual([
      'Climate Policy',
      'Bob intro.',
      '[T]',
      'Dave writes evidence.',
      PASTED,
    ])
    expect(texts(replay.docAtFrame(3)).at(-1)).toBe('Carol point')
    expect(texts(replay.docAtFrame(4))[1]).toBe('Bob .')
    expect(texts(replay.docAtFrame(6))[5]).toBe(' point')
  })

  it('seeks by time, including deep links between frames', () => {
    const { room } = groupEssay()
    const replay = new Replay(room.rows)
    expect(replay.frameAtTime(MONDAY_10AM - 1)).toBe(-1)
    expect(texts(replay.docAtTime(MONDAY_10AM - 1))).toEqual([])
    // Tue 15:00: Dave's work is in, Carol's (Tue 16:00) is not.
    const tue3pm = MONDAY_10AM + DAY + 5 * HOUR
    expect(texts(replay.docAtTime(tue3pm))).toEqual([
      'Climate Policy',
      'Bob intro.',
      '[T]',
      'Dave writes evidence.',
      PASTED,
    ])
  })

  it('every frame is a valid document for the editor schema (the player can render it)', () => {
    const { room } = groupEssay()
    const replay = new Replay(room.rows)
    for (let i = -1; i < replay.frames.length; i++) {
      const doc = json(replay.docAtFrame(i))
      expect(
        () =>
          schema.nodeFromJSON(doc.content?.length ? doc : { type: 'doc', content: [{ type: 'paragraph' }] }).check(),
        `frame ${i}`,
      ).not.toThrow()
    }
  })

  it('keyframes give exactly the same frames as replaying every row from the start', () => {
    const { room } = groupEssay()
    const withKeyframes = new Replay(room.rows, 2)
    const plain = new Replay(room.rows, 10_000)
    for (let i = -1; i < plain.frames.length; i++) {
      expect(json(withKeyframes.docAtFrame(i)), `frame ${i}`).toEqual(json(plain.docAtFrame(i)))
    }
  })

  it('handles long sessions: one keystroke per frame, keyframes every 50', () => {
    const room = new Room()
    const a = room.join('a', 1)
    const b = room.join('b', 2)
    a.addBlock(paragraph())
    for (let i = 0; i < 60; i++) {
      ;(i % 2 ? a : b).type(0, String(i % 10), 3000) // alternating authors → one frame per key
    }
    const replay = new Replay(room.rows)
    expect(replay.frames.length).toBe(61)
    expect(texts(replay.docAtFrame(60))[0]).toBe(Array.from({ length: 60 }, (_, i) => i % 10).join(''))
    expect(texts(replay.docAtFrame(55))[0]).toBe(Array.from({ length: 55 }, (_, i) => i % 10).join(''))
  })

  it('replays concurrent offline edits in the order the room received them', () => {
    const room = new Room()
    const bob = room.join('bob', 1)
    const dave = room.join('dave', 2)
    bob.addBlock(paragraph('start'))
    dave.disconnect()
    dave.type(0, ' dave-offline')
    bob.type(0, ' bob-online')
    room.advance(HOUR)
    dave.reconnect()
    const replay = new Replay(room.rows)
    const last = replay.frames.length - 1
    expect(json(replay.docAtFrame(last))).toEqual(room.json())
    expect(texts(replay.docAtFrame(last - 1))[0]).toBe('start bob-online') // before Dave reconnects
    expect(replay.frames.at(-1)!.userId).toBe('dave')
  })
})

describe('player cursor', () => {
  // Many small frames (alternating authors) so seeks cross keyframes.
  function busyRoom() {
    const room = new Room()
    const a = room.join('a', 1)
    const b = room.join('b', 2)
    a.addBlock(paragraph())
    for (let i = 0; i < 40; i++) {
      ;(i % 2 ? b : a).type(0, String(i % 10), 100)
      if (i % 7 === 6) b.backspace(0, 0, 1)
    }
    return room
  }

  it('shows exactly the keyframe-built state after any sequence of seeks', () => {
    const replay = new Replay(busyRoom().rows, 5)
    const cursor = new ReplayCursor(replay, 3)
    const last = replay.frames.length - 1
    const targets = [0, 1, 2, 3, 10, 9, last, -1, 4, 5, 6, 7, 8, last + 10, 2, 2]
    const kinds = new Set<string>()
    for (const t of targets) {
      kinds.add(cursor.seek(t))
      expect(texts(cursor.doc)).toEqual(texts(replay.docAtFrame(t)))
      expect(cursor.frame).toBe(Math.max(-1, Math.min(t, last)))
    }
    expect(kinds).toEqual(new Set(['advanced', 'rebuilt', 'same']))
  })

  it('keeps the same doc while playing forward, so the editor stays bound', () => {
    const replay = new Replay(busyRoom().rows)
    const cursor = new ReplayCursor(replay)
    const doc = cursor.doc
    const mirror = new Y.Doc()
    for (let i = 0; i < replay.frames.length; i++) {
      expect(cursor.seek(i)).toBe('advanced')
      for (const row of cursor.lastApplied) Y.applyUpdate(mirror, row.update)
      expect(texts(mirror)).toEqual(texts(cursor.doc))
    }
    expect(cursor.doc).toBe(doc)
    cursor.seek(0)
    expect(cursor.lastApplied).toEqual([])
  })

  it('paces playback so the whole replay lasts at most 30 s at 1×', () => {
    for (const rows of [1, 10, 120, 1875, 50_000]) {
      for (const speed of [1, 4, 16]) {
        const { delayMs, rowsPerTick } = playbackPlan(rows, speed)
        const total = Math.ceil(rows / rowsPerTick) * delayMs
        expect(total, `${rows} rows at ${speed}×`).toBeLessThanOrEqual(MAX_REPLAY_MS / speed + delayMs)
        expect(delayMs).toBeGreaterThan(0)
      }
    }
    // Short documents don't crawl: a few rows step at most every 250 ms.
    expect(playbackPlan(10, 1)).toEqual({ delayMs: 250, rowsPerTick: 1 })
    // Long ones batch rows per tick instead of setting sub-frame timers.
    expect(playbackPlan(50_000, 1).rowsPerTick).toBeGreaterThan(1)
  })
})

describe('row-by-row playback, streaming and author colours', () => {
  it('every row is a step: typing appears letter by letter', () => {
    const room = new Room()
    const a = room.join('a', 1)
    a.addBlock(paragraph())
    a.type(0, 'abc')
    const replay = new Replay(room.rows)
    expect(replay.rowCount).toBe(4)
    expect([0, 1, 2, 3].map((i) => texts(replay.docAtRow(i)))).toEqual([[''], ['a'], ['ab'], ['abc']])
    const cursor = new ReplayCursor(replay)
    const seen: string[] = []
    for (let i = 0; i < replay.rowCount; i++) {
      cursor.seekRow(i)
      seen.push(texts(cursor.doc)[0] ?? '')
    }
    expect(seen).toEqual(['', 'a', 'ab', 'abc'])
  })

  it('appending pages gives the same replay as loading everything at once', () => {
    const { room } = groupEssay()
    const whole = new Replay(room.rows, 3)
    const streamed = new Replay(room.rows.slice(0, 7), 3)
    streamed.append(room.rows.slice(7, 30))
    streamed.append(room.rows.slice(30))
    expect(streamed.frames.map((f) => [f.userId, f.rows.length])).toEqual(
      whole.frames.map((f) => [f.userId, f.rows.length]),
    )
    for (let f = -1; f < whole.frames.length; f++)
      expect(texts(streamed.docAtFrame(f))).toEqual(texts(whole.docAtFrame(f)))
    for (const i of [0, 5, 26, 40, room.rows.length - 1])
      expect(texts(streamed.docAtRow(i))).toEqual(texts(whole.docAtRow(i)))
  })

  it('colours every character by its author, moved text by its original author', () => {
    const room = new Room()
    const bob = room.join('bob', 1)
    const dave = room.join('dave', 2)
    bob.addBlock(paragraph())
    bob.type(0, 'bob text ')
    dave.type(0, 'dave text that bob moves')
    const replay0 = new Replay(room.rows)
    const last0 = replay0.docAtRow(replay0.rowCount - 1)
    expect(replay0.authorRuns(last0)).toEqual([
      { userId: 'bob', length: 'bob text '.length },
      { userId: 'dave', length: 'dave text that bob moves'.length },
    ])
    bob.cut(0, 9, 9 + 'dave text that bob moves'.length)
    bob.addBlock(paragraph())
    bob.paste(1, 'dave text that bob moves')
    const replay = new Replay(room.rows)
    const runs = replay.authorRuns(replay.docAtRow(replay.rowCount - 1))
    expect(runs).toEqual([
      { userId: 'bob', length: 'bob text '.length },
      { userId: 'dave', length: 'dave text that bob moves'.length },
    ])
  })
})
