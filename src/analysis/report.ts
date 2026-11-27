/**
 * The contribution report for one group document (CLAUDE.md §4). Pure: the
 * input is the ordered attribution log plus the group's context; the output
 * is per-student metrics, integrity warnings and flags. Nothing here decides
 * anything — flags point at evidence for a teacher to review.
 */

import * as Y from 'yjs'
import { InsertIndex, rebuild, survivingSegments, type ContentType, type SurvivingSegment } from './attribution'
import { detectMoves, type MoveInfo } from './moves'
import {
  DEFAULT_FLAG_CONFIG,
  DEFAULT_TIME_ZONE,
  DEFAULT_WEIGHTS,
  SESSION_GAP_MS,
  type FlagConfig,
  type Weights,
} from './config'

/** One yjs_update_log row (§3), with the update decoded from base64. */
export interface LogRow {
  id: number
  user_id: string
  update: Uint8Array
  inserted_chars: number
  deleted_items: number
  pasted: number
  /** 1 when the row is a .docx import (P11); absent on rows logged before P11. */
  imported?: number
  /** 1 when the row arrived in a reconnect catch-up: typed offline, delivered at once. Never "pasted". */
  offline?: number
  bytes: number
  created_at: number
}

export interface ReportInput {
  /** Ordered by id. */
  rows: readonly LogRow[]
  memberIds: readonly string[]
  /** Section teachers and the department admin: logged, never counted for a student. */
  instructorIds: readonly string[]
  dueAt: number
  submittedAt: number | null
  /** When the assignment was created; shapes the last-minute window. */
  createdAt?: number | null
  weights?: Weights
  flagConfig?: FlagConfig
  timeZone?: string
}

const CONTENT_TYPES: ContentType[] = ['prose', 'heading', 'list', 'tableText', 'tableNumeric']

export interface StudentMetrics {
  userId: string
  rowCount: number
  typedChars: number
  /** Pasted from outside the document (moves excluded). */
  pastedChars: number
  /** Re-inserted text that was deleted earlier in the document (cut + paste, undo). Credited to its original authors. */
  movedChars: number
  /** Typed offline and delivered on reconnect (counted as typed, timestamped on arrival). */
  offlineChars: number
  importedChars: number
  survivingByType: Record<ContentType, number>
  survivingChars: number
  survivingPastedChars: number
  survivingImportedChars: number
  deletedOwn: number
  deletedOthers: number
  /** Characters this student wrote that teammates deleted (moves excluded). */
  removedByOthers: number
  activeDays: number
  sessions: number
  /** Sum of session lengths, at least one minute per session. */
  activeMinutes: number
  /** Fastest typing (not pasted), in characters per minute over a window of 15–60 s. */
  maxTypingCpm: number
  lastMinuteShare: number
  firstEditAt: number | null
  lastEditAt: number | null
  lateRows: number
  /** Edits after submission: kept and shown, not scored. */
  afterSubmissionRows: number
  afterSubmissionChars: number
  /** §4.3, labelled "Hypothetical" in every UI. */
  weightedSurviving: number
  share: number
}

export interface Evidence {
  logId: number
  at: number
  summary: string
}

export type FlagRule = keyof FlagConfig

export interface Flag {
  id: string
  userId: string
  rule: FlagRule
  threshold: number
  measured: number
  evidence: Evidence[]
}

export type IntegrityWarning =
  | { kind: 'client_id_conflict'; clientId: number; userIds: string[] }
  | { kind: 'non_member_rows'; userId: string; rows: number }
  | { kind: 'late_rows'; userId: string; rows: number }
  | { kind: 'after_submission_rows'; userId: string; rows: number }

export interface InstructorEdits {
  userId: string
  rows: number
  insertedChars: number
}

export interface Report {
  /** Last log id included; the cache is stale when the log has rows past it. */
  logCursor: number
  /** The time the scores describe: submission, or now for an unsubmitted group. */
  scoredAt: number | null
  perStudent: StudentMetrics[]
  flags: Flag[]
  /**
   * Each rule's measured value for every student, flagged or not — for teacher
   * feedback and calibration. Keys are rule names, plus churn_surviving and
   * single_session_group for the second condition of those rules.
   */
  measures: Record<string, Record<string, number>>
  integrity: IntegrityWarning[]
  instructorEdits: InstructorEdits[]
}

/** A surviving run of characters, credited to whoever wrote it (moves go back to their original author). */
interface Credit {
  userId: string
  type: ContentType
  logId: number | null
  length: number
  pasted: boolean
  imported: boolean
}

export function computeReport(input: ReportInput): Report {
  const weights = { ...DEFAULT_WEIGHTS, ...input.weights }
  const config = { ...DEFAULT_FLAG_CONFIG, ...input.flagConfig }
  const timeZone = input.timeZone ?? DEFAULT_TIME_ZONE
  const allRows = [...input.rows].sort((a, b) => a.id - b.id)
  // Score the document as it was submitted; later edits are reported, not scored.
  const rows = input.submittedAt ? allRows.filter((r) => r.created_at <= input.submittedAt!) : allRows
  const afterRows = input.submittedAt ? allRows.filter((r) => r.created_at > input.submittedAt!) : []
  const members = new Set(input.memberIds)
  const instructors = new Set(input.instructorIds.filter((id) => !members.has(id)))
  const rowById = new Map(rows.map((r) => [r.id, r]))

  const { doc, clientToUser, warnings } = rebuild(rows)
  const segments = survivingSegments(doc, clientToUser, new InsertIndex(rows))
  const { moves, movedOut, movedCharAuthor } = detectMoves(rows, clientToUser)
  const integrity: IntegrityWarning[] = warnings.map((w) => ({ ...w }))

  const credits = creditSegments(segments, movedCharAuthor, rowById)
  const rowsBy = groupBy(rows, (r) => r.user_id)
  const windowMs = lastMinuteWindowMs(config.last_minute, input.dueAt, input.createdAt ?? null)
  const windowStart = input.dueAt - windowMs

  // Deletions, with characters later moved back excluded.
  const deletedBy = new Map<string, { own: number; others: number }>()
  const removedFrom = new Map<string, number>()
  for (const row of rows) {
    const moved = { ...(movedOut.get(row.id) ?? {}) }
    const d = deletedBy.get(row.user_id) ?? { own: 0, others: 0 }
    for (const [client, ranges] of Y.decodeUpdate(row.update).ds.clients) {
      const owner = clientToUser.get(client) ?? '(unattributed)'
      for (const r of ranges) {
        const back = Math.min(r.len, moved[owner] ?? 0)
        moved[owner] = (moved[owner] ?? 0) - back
        const len = r.len - back
        if (owner === row.user_id) d.own += len
        else {
          d.others += len
          removedFrom.set(owner, (removedFrom.get(owner) ?? 0) + len)
        }
      }
    }
    deletedBy.set(row.user_id, d)
  }

  const perStudent: StudentMetrics[] = input.memberIds.map((userId) => {
    const mine = rowsBy.get(userId) ?? []
    const survivingByType = Object.fromEntries(CONTENT_TYPES.map((t) => [t, 0])) as Record<ContentType, number>
    const survivingPastedByType = { ...survivingByType }
    const survivingImportedByType = { ...survivingByType }
    for (const c of credits) {
      if (c.userId !== userId) continue
      survivingByType[c.type] += c.length
      if (c.pasted) survivingPastedByType[c.type] += c.length
      if (c.imported) survivingImportedByType[c.type] += c.length
    }
    const movedIn = (r: LogRow) => moves.get(r.id)?.movedChars ?? 0
    const inserted = sum(mine, (r) => r.inserted_chars - movedIn(r))
    const insertedInWindow = sum(
      mine.filter((r) => r.created_at > windowStart && r.created_at <= input.dueAt),
      (r) => r.inserted_chars - movedIn(r),
    )
    const sessions = sessionsOf(mine)
    const deleted = deletedBy.get(userId) ?? { own: 0, others: 0 }
    const removedByOthers = removedFrom.get(userId) ?? 0
    const mineAfter = afterRows.filter((r) => r.user_id === userId)
    const weighted = (by: Record<ContentType, number>) => CONTENT_TYPES.reduce((acc, t) => acc + by[t] * weights[t], 0)
    return {
      userId,
      rowCount: mine.length,
      typedChars: sum(
        mine.filter((r) => r.pasted !== 1 && r.imported !== 1),
        (r) => r.inserted_chars - movedIn(r),
      ),
      pastedChars: sum(
        mine.filter((r) => r.pasted === 1),
        (r) => r.inserted_chars - movedIn(r),
      ),
      movedChars: sum(mine, movedIn),
      offlineChars: sum(
        mine.filter((r) => r.offline === 1),
        (r) => r.inserted_chars - movedIn(r),
      ),
      importedChars: sum(
        mine.filter((r) => r.imported === 1),
        (r) => r.inserted_chars,
      ),
      survivingByType,
      survivingChars: CONTENT_TYPES.reduce((acc, t) => acc + survivingByType[t], 0),
      survivingPastedChars: CONTENT_TYPES.reduce((acc, t) => acc + survivingPastedByType[t], 0),
      survivingImportedChars: CONTENT_TYPES.reduce((acc, t) => acc + survivingImportedByType[t], 0),
      deletedOwn: deleted.own,
      deletedOthers: deleted.others,
      removedByOthers,
      activeDays: new Set(mine.map((r) => dayKey(r.created_at, timeZone))).size,
      sessions: sessions.length,
      activeMinutes: Math.round(
        sum(sessions, (s) => Math.max(60_000, s.at(-1)!.created_at - s[0]!.created_at)) / 60_000,
      ),
      maxTypingCpm: fastestMinute(mine, moves).chars,
      lastMinuteShare: inserted > 0 ? insertedInWindow / inserted : 0,
      firstEditAt: mine[0]?.created_at ?? null,
      lastEditAt: mine.at(-1)?.created_at ?? null,
      lateRows: mine.filter((r) => r.created_at > input.dueAt).length,
      afterSubmissionRows: mineAfter.length,
      afterSubmissionChars: sum(mineAfter, (r) => r.inserted_chars),
      weightedSurviving: Math.max(
        0,
        weighted(survivingByType) -
          (1 - weights.pastedMultiplier) * weighted(survivingPastedByType) -
          (1 - weights.importedMultiplier) * weighted(survivingImportedByType) +
          weights.editingOthers * deleted.others +
          weights.removedByOthers * removedByOthers,
      ),
      share: 0,
    }
  })
  const total = sum(perStudent, (s) => s.weightedSurviving)
  for (const s of perStudent) s.share = total > 0 ? s.weightedSurviving / total : 0

  // Integrity: who wrote that isn't a member or instructor; late and after-submission rows.
  const instructorEdits: InstructorEdits[] = []
  for (const [userId, mine] of groupBy(allRows, (r) => r.user_id)) {
    if (instructors.has(userId)) {
      instructorEdits.push({ userId, rows: mine.length, insertedChars: sum(mine, (r) => r.inserted_chars) })
    } else if (!members.has(userId)) {
      integrity.push({ kind: 'non_member_rows', userId, rows: mine.length })
    }
  }
  for (const s of perStudent) {
    if (s.lateRows) integrity.push({ kind: 'late_rows', userId: s.userId, rows: s.lateRows })
    if (s.afterSubmissionRows)
      integrity.push({ kind: 'after_submission_rows', userId: s.userId, rows: s.afterSubmissionRows })
  }

  const { flags, measures } = computeFlags(
    perStudent,
    rowsBy,
    credits,
    rowById,
    moves,
    config,
    windowStart,
    input.dueAt,
  )
  return {
    logCursor: allRows.at(-1)?.id ?? 0,
    scoredAt: input.submittedAt,
    perStudent,
    flags,
    measures,
    integrity,
    instructorEdits,
  }
}

/** The last-minute window: `hours`, or `createdFraction` of the time from creation to due date, if shorter. */
export function lastMinuteWindowMs(cfg: FlagConfig['last_minute'], dueAt: number, createdAt: number | null): number {
  const byHours = cfg.hours * 3600_000
  if (!createdAt || createdAt >= dueAt) return byHours
  return Math.min(byHours, cfg.createdFraction * (dueAt - createdAt))
}

/**
 * Surviving segments, with every moved character credited exactly to its
 * original author (character by character, not pro rata).
 */
function creditSegments(
  segments: readonly SurvivingSegment[],
  movedCharAuthor: (client: number, clock: number) => string | undefined,
  rowById: Map<number, LogRow>,
): Credit[] {
  const out: Credit[] = []
  for (const seg of segments) {
    const row = seg.logId === null ? undefined : rowById.get(seg.logId)
    const pasted = row?.pasted === 1
    const imported = row?.imported === 1
    // Split the run wherever the credited author changes.
    let runAuthor: string | undefined
    let runMoved = false
    let runLen = 0
    const flush = () => {
      if (runLen === 0) return
      out.push({
        userId: runAuthor ?? seg.userId,
        type: seg.type,
        logId: seg.logId,
        length: runLen,
        pasted: !runMoved && pasted,
        imported: !runMoved && imported,
      })
    }
    for (let i = 0; i < seg.length; i++) {
      const original = movedCharAuthor(seg.client, seg.clock + i)
      const moved = original !== undefined
      const author = original ?? seg.userId
      if (i > 0 && (author !== (runAuthor ?? seg.userId) || moved !== runMoved)) {
        flush()
        runLen = 0
      }
      runAuthor = author
      runMoved = moved
      runLen++
    }
    flush()
  }
  return out
}

/** Bursts shorter than this are measured as if they took this long, so a handful of keys can't look superhuman. */
const MIN_BURST_MS = 15_000

/**
 * The fastest typing (not pasted, not moved), as characters per minute over
 * any window of up to a minute (at least MIN_BURST_MS).
 */
function fastestMinute(
  rows: readonly LogRow[],
  moves: Map<number, MoveInfo>,
): { chars: number; burstChars: number; from: LogRow | null; to: LogRow | null } {
  const typed = rows
    .filter((r) => r.pasted !== 1 && r.imported !== 1 && r.offline !== 1 && r.inserted_chars > 0)
    .sort((a, b) => a.created_at - b.created_at)
  const own = (r: LogRow) => r.inserted_chars - (moves.get(r.id)?.movedChars ?? 0)
  let best = { chars: 0, burstChars: 0, from: null as LogRow | null, to: null as LogRow | null }
  let lo = 0
  let inWindow = 0
  for (let hi = 0; hi < typed.length; hi++) {
    inWindow += own(typed[hi]!)
    while (typed[hi]!.created_at - typed[lo]!.created_at > 60_000) inWindow -= own(typed[lo++]!)
    const span = Math.max(MIN_BURST_MS, typed[hi]!.created_at - typed[lo]!.created_at)
    const rate = Math.round((inWindow * 60_000) / span)
    if (rate > best.chars) best = { chars: rate, burstChars: inWindow, from: typed[lo]!, to: typed[hi]! }
  }
  return best
}

function computeFlags(
  students: StudentMetrics[],
  rowsBy: Map<string, LogRow[]>,
  credits: Credit[],
  rowById: Map<number, LogRow>,
  moves: Map<number, MoveInfo>,
  config: FlagConfig,
  windowStart: number,
  dueAt: number,
): { flags: Flag[]; measures: Report['measures'] } {
  const flags: Flag[] = []
  const measures: Report['measures'] = {}
  const groupSize = students.length
  const groupSessions = sum(students, (s) => s.sessions)
  const evidenceOf = (row: LogRow, summary: string): Evidence => ({ logId: row.id, at: row.created_at, summary })
  const add = (userId: string, rule: FlagRule, threshold: number, measured: number, evidence: Evidence[]) =>
    flags.push({ id: `${rule}:${userId}`, userId, rule, threshold, measured, evidence })

  for (const s of students) {
    const mine = rowsBy.get(s.userId) ?? []
    const others = students.filter((o) => o.userId !== s.userId)
    const m: Record<string, number> = (measures[s.userId] = {})

    m.no_activity = s.rowCount
    if (s.rowCount === 0) add(s.userId, 'no_activity', 0, 0, [])

    const lowShare = config.low_share.fraction * (1 / groupSize)
    m.low_share = s.share * groupSize // share relative to an equal share; compare with low_share.fraction
    if (groupSize > 1 && s.share < lowShare) {
      const bySegment = credits
        .filter((c) => c.userId === s.userId && c.logId !== null)
        .sort((a, b) => b.length - a.length)
        .slice(0, 5)
        .map((c) => evidenceOf(rowById.get(c.logId!)!, `${c.length} surviving characters (${c.type})`))
      add(s.userId, 'low_share', lowShare, s.share, bySegment)
    }

    // Last minute: only when the student stands out from teammates who also wrote.
    m.last_minute = s.lastMinuteShare
    const othersWritten = sum(others, (o) => o.typedChars + o.pastedChars)
    const othersShare =
      othersWritten > 0 ? sum(others, (o) => o.lastMinuteShare * (o.typedChars + o.pastedChars)) / othersWritten : 0
    if (s.lastMinuteShare > config.last_minute.share && othersShare <= config.last_minute.share) {
      const inWindow = mine.filter((r) => r.created_at > windowStart && r.created_at <= dueAt)
      const ends = [inWindow[0], inWindow.at(-1)].filter((r, i, a): r is LogRow => !!r && a.indexOf(r) === i)
      add(s.userId, 'last_minute', config.last_minute.share, s.lastMinuteShare, [
        ...ends.map((r, i) =>
          evidenceOf(r, i === 0 ? 'First edit in the last-minute window' : 'Last edit in the window'),
        ),
      ])
    }

    const written = s.typedChars + s.pastedChars
    const pasteShare = written > 0 ? s.pastedChars / written : 0
    m.paste_heavy = pasteShare
    if (pasteShare > config.paste_heavy.share) {
      add(
        s.userId,
        'paste_heavy',
        config.paste_heavy.share,
        pasteShare,
        mine
          .filter((r) => r.pasted === 1 && r.inserted_chars - (moves.get(r.id)?.movedChars ?? 0) > 0)
          .map((r) => evidenceOf(r, `Pasted ${r.inserted_chars - (moves.get(r.id)?.movedChars ?? 0)} characters`)),
      )
    }

    m.churn = written > 0 ? s.deletedOwn / written : 0
    m.churn_surviving = s.survivingChars
    if (
      written > 0 &&
      s.deletedOwn > config.churn.deletedRatio * written &&
      s.survivingChars < config.churn.maxSurviving
    ) {
      const deletions = mine
        .map((r) => ({ r, own: ownDeletions(r, s.userId, rowsBy) }))
        .filter((d) => d.own > 0)
        .sort((a, b) => b.own - a.own)
        .slice(0, 5)
        .map((d) => evidenceOf(d.r, `Deleted ${d.own} of their own characters`))
      add(s.userId, 'churn', config.churn.deletedRatio, s.deletedOwn / written, deletions)
    }

    m.single_session = s.sessions
    m.single_session_group = groupSessions
    if (
      s.rowCount > 0 &&
      s.sessions <= config.single_session.maxSessions &&
      groupSessions >= config.single_session.groupMinSessions
    ) {
      const session = sessionsOf(mine)[0]!
      const ends = [session[0]!, session.at(-1)!].filter((r, i, a) => a.indexOf(r) === i)
      add(s.userId, 'single_session', config.single_session.maxSessions, s.sessions, [
        ...ends.map((r, i) => evidenceOf(r, i === 0 ? 'Session start' : 'Session end')),
      ])
    }

    // Fast typing: typed text arriving faster than a person types. Evidence for the teacher, not a verdict.
    const fastest = fastestMinute(mine, moves)
    m.fast_typing = fastest.chars
    if (
      s.typedChars >= config.fast_typing.minChars &&
      fastest.chars > config.fast_typing.cpm &&
      fastest.from &&
      fastest.to
    ) {
      add(s.userId, 'fast_typing', config.fast_typing.cpm, fastest.chars, [
        evidenceOf(
          fastest.from,
          `Start of a burst: ${fastest.burstChars} typed characters at ${fastest.chars} per minute`,
        ),
        ...(fastest.to !== fastest.from ? [evidenceOf(fastest.to, 'End of the burst')] : []),
      ])
    }
  }
  return { flags, measures }
}

/** Characters this row deleted that the same user had inserted (by the client ids in their own rows). */
function ownDeletions(row: LogRow, userId: string, rowsBy: Map<string, LogRow[]>): number {
  const ownClients = new Set<number>()
  for (const r of rowsBy.get(userId) ?? []) {
    for (const st of Y.decodeUpdate(r.update).structs) ownClients.add(st.id.client)
  }
  let n = 0
  for (const [client, ranges] of Y.decodeUpdate(row.update).ds.clients) {
    if (ownClients.has(client)) for (const r of ranges) n += r.len
  }
  return n
}

/** Rows split into sessions wherever the gap exceeds SESSION_GAP_MS. */
export function sessionsOf(rows: readonly LogRow[]): LogRow[][] {
  const sorted = [...rows].sort((a, b) => a.created_at - b.created_at)
  const sessions: LogRow[][] = []
  for (const row of sorted) {
    const current = sessions.at(-1)
    if (current && row.created_at - current.at(-1)!.created_at <= SESSION_GAP_MS) current.push(row)
    else sessions.push([row])
  }
  return sessions
}

function dayKey(ms: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms)
}

function groupBy<T>(items: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>()
  for (const item of items) {
    const k = key(item)
    const list = out.get(k) ?? []
    list.push(item)
    out.set(k, list)
  }
  return out
}

function sum<T>(items: readonly T[], f: (t: T) => number): number {
  return items.reduce((acc, item) => acc + f(item), 0)
}
