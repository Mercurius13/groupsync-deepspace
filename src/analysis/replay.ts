/**
 * Replay model for the P4 player (CLAUDE.md §5). Pure: frames and document
 * states come only from the attribution log, so a teacher can watch a group
 * document being built from an empty page.
 *
 * - A frame is consecutive rows by the same user, each within FRAME_GAP_MS
 *   of the previous one.
 * - Every KEYFRAME_EVERY frames a keyframe stores the full state, so seeking
 *   applies at most KEYFRAME_EVERY - 1 frames on top of a keyframe.
 */

import * as Y from 'yjs'
import type { LogRow } from './report'
import { UNATTRIBUTED, walkTexts } from './attribution'
import { detectMoves } from './moves'

export const FRAME_GAP_MS = 2000
export const KEYFRAME_EVERY = 50

export interface Frame {
  index: number
  userId: string
  startAt: number
  endAt: number
  firstLogId: number
  lastLogId: number
  rows: LogRow[]
}

export function buildFrames(rows: readonly LogRow[], gapMs = FRAME_GAP_MS): Frame[] {
  return new Replay(rows, KEYFRAME_EVERY, gapMs).frames
}

export class Replay {
  readonly frames: Frame[] = []
  /** Every row, in id order. */
  readonly rows: LogRow[] = []
  /** keyframes[k] = full state after frame k * keyframeEvery (refreshed while that frame grows). */
  private readonly keyframes: Uint8Array[] = []
  /** Index into `rows` of each frame's first row. */
  private readonly frameFirstRow: number[] = []
  /** Frame index of each row. */
  private readonly rowFrame: number[] = []
  private readonly tip = new Y.Doc({ gc: false })
  readonly clientToUser = new Map<number, string>()
  private moveAuthorCache: ((client: number, clock: number) => string | undefined) | null = null

  constructor(
    rows: readonly LogRow[],
    private readonly keyframeEvery = KEYFRAME_EVERY,
    private readonly gapMs = FRAME_GAP_MS,
  ) {
    this.append(rows)
  }

  /** Adds rows that arrived later (the player streams the log page by page). */
  append(rows: readonly LogRow[]): void {
    const lastId = this.rows.at(-1)?.id ?? -Infinity
    for (const row of [...rows].sort((a, b) => a.id - b.id)) {
      if (row.id <= lastId && this.rows.some((r) => r.id === row.id)) continue
      Y.applyUpdate(this.tip, row.update)
      for (const st of Y.decodeUpdate(row.update).structs) {
        if (!this.clientToUser.has(st.id.client)) this.clientToUser.set(st.id.client, row.user_id)
      }
      const last = this.frames.at(-1)
      if (last && last.userId === row.user_id && row.created_at - last.endAt <= this.gapMs) {
        last.rows.push(row)
        last.endAt = row.created_at
        last.lastLogId = row.id
      } else {
        this.frames.push({
          index: this.frames.length,
          userId: row.user_id,
          startAt: row.created_at,
          endAt: row.created_at,
          firstLogId: row.id,
          lastLogId: row.id,
          rows: [row],
        })
        this.frameFirstRow.push(this.rows.length)
      }
      this.rowFrame.push(this.frames.length - 1)
      this.rows.push(row)
      const f = this.frames.length - 1
      if (f % this.keyframeEvery === 0) this.keyframes[f / this.keyframeEvery] = Y.encodeStateAsUpdate(this.tip)
    }
    this.moveAuthorCache = null
  }

  get rowCount(): number {
    return this.rows.length
  }

  frameOfRow(rowIndex: number): number {
    return rowIndex < 0 ? -1 : (this.rowFrame[rowIndex] ?? -1)
  }

  /** Index of a frame's last row. */
  lastRowOfFrame(frameIndex: number): number {
    if (frameIndex < 0) return -1
    const next = this.frameFirstRow[frameIndex + 1]
    return (next ?? this.rows.length) - 1
  }

  /** A fresh doc holding the state after `frameIndex`; -1 is the empty page. */
  docAtFrame(frameIndex: number): Y.Doc {
    const doc = new Y.Doc({ gc: false })
    if (frameIndex < 0 || this.frames.length === 0) return doc
    const target = Math.min(frameIndex, this.frames.length - 1)
    const k = Math.floor(target / this.keyframeEvery)
    Y.applyUpdate(doc, this.keyframes[k]!)
    for (let i = k * this.keyframeEvery + 1; i <= target; i++) {
      for (const row of this.frames[i]!.rows) Y.applyUpdate(doc, row.update)
    }
    return doc
  }

  /** A fresh doc holding the state after row `rowIndex` (-1: empty page). */
  docAtRow(rowIndex: number): Y.Doc {
    if (rowIndex < 0 || this.rows.length === 0) return new Y.Doc({ gc: false })
    const target = Math.min(rowIndex, this.rows.length - 1)
    const f = this.rowFrame[target]!
    const doc = this.docAtFrame(f - 1)
    for (let i = this.frameFirstRow[f]!; i <= target; i++) Y.applyUpdate(doc, this.rows[i]!.update)
    return doc
  }

  /** Index of the last frame that started at or before `at`; -1 before the first. */
  frameAtTime(at: number): number {
    let lo = 0
    let hi = this.frames.length - 1
    let found = -1
    while (lo <= hi) {
      const mid = (lo + hi) >> 1
      if (this.frames[mid]!.startAt <= at) {
        found = mid
        lo = mid + 1
      } else {
        hi = mid - 1
      }
    }
    return found
  }

  /** Index of the last row logged at or before `at`; -1 before the first. */
  rowAtTime(at: number): number {
    let found = -1
    for (let i = 0; i < this.rows.length; i++) if (this.rows[i]!.created_at <= at) found = i
    return found
  }

  docAtTime(at: number): Y.Doc {
    return this.docAtFrame(this.frameAtTime(at))
  }

  /**
   * Who wrote each visible character of `doc`, as runs in document order.
   * Moved text (cut + paste, undo) keeps its original author, as in the report.
   */
  authorRuns(doc: Y.Doc): { userId: string; length: number }[] {
    this.moveAuthorCache ??= detectMoves(this.rows, this.clientToUser).movedCharAuthor
    const moved = this.moveAuthorCache
    const runs: { userId: string; length: number }[] = []
    const push = (userId: string, length: number) => {
      const last = runs.at(-1)
      if (last && last.userId === userId) last.length += length
      else runs.push({ userId, length })
    }
    walkTexts(doc, (text) => {
      for (let item = text._start; item; item = item.right) {
        if (item.deleted || !(item.content instanceof Y.ContentString)) continue
        const inserter = this.clientToUser.get(item.id.client) ?? UNATTRIBUTED
        for (let i = 0; i < item.length; i++) push(moved(item.id.client, item.id.clock + i) ?? inserter, 1)
      }
    })
    return runs
  }
}

/**
 * The player's moving read head, one log row at a time (a typed character is
 * one row, so playback shows text appearing letter by letter). It holds one
 * Y.Doc while playing forward; seeking back, or far ahead, swaps in a fresh
 * doc built from the nearest keyframe, and `seekRow` says which happened.
 */
export class ReplayCursor {
  doc: Y.Doc
  row = -1
  /** Rows applied by the last 'advanced' seek, for mirrors of `doc` (empty otherwise). */
  lastApplied: LogRow[] = []

  constructor(
    readonly replay: Replay,
    /** Forward jumps longer than this many rows rebuild from a keyframe instead. */
    private readonly maxStep = 500,
  ) {
    this.doc = replay.docAtRow(-1)
  }

  get lastRow(): number {
    return this.replay.rowCount - 1
  }

  get frame(): number {
    return this.replay.frameOfRow(this.row)
  }

  seekRow(target: number): 'same' | 'advanced' | 'rebuilt' {
    const to = Math.max(-1, Math.min(target, this.lastRow))
    this.lastApplied = []
    if (to === this.row) return 'same'
    if (to > this.row && to - this.row <= this.maxStep) {
      for (let i = this.row + 1; i <= to; i++) {
        const row = this.replay.rows[i]!
        Y.applyUpdate(this.doc, row.update)
        this.lastApplied.push(row)
      }
      this.row = to
      return 'advanced'
    }
    this.doc = this.replay.docAtRow(to)
    this.row = to
    return 'rebuilt'
  }

  /** Seek to the end of a frame (-1: empty page). */
  seek(frameIndex: number): 'same' | 'advanced' | 'rebuilt' {
    const f = Math.min(frameIndex, this.replay.frames.length - 1)
    return this.seekRow(this.replay.lastRowOfFrame(f))
  }
}

/** The whole replay lasts at most this long at 1× (Jason, 2026-11-27). */
export const MAX_REPLAY_MS = 30_000
/** Slowest step, so a short document doesn't crawl. */
const MAX_STEP_MS = 250
/** Fastest timer tick; below it several rows are applied per tick instead. */
const MIN_TICK_MS = 16

/**
 * How to pace playback of `rowCount` rows: one step every `delayMs`, applying
 * `rowsPerTick` rows each time, so the full replay takes at most
 * MAX_REPLAY_MS / speed.
 */
export function playbackPlan(rowCount: number, speed: number): { delayMs: number; rowsPerTick: number } {
  const total = MAX_REPLAY_MS / speed
  const perRow = Math.min(MAX_STEP_MS / speed, total / Math.max(1, rowCount))
  if (perRow >= MIN_TICK_MS) return { delayMs: perRow, rowsPerTick: 1 }
  const rowsPerTick = Math.ceil(MIN_TICK_MS / perRow)
  return { delayMs: perRow * rowsPerTick, rowsPerTick }
}
