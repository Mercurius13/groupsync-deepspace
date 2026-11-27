/**
 * Rebuilds a document from yjs_update_log rows and attributes the characters
 * that survive in it. Pure: depends only on yjs, never on DeepSpace.
 */
import * as Y from 'yjs'

/** The fields of a yjs_update_log row this module reads. */
export interface AttributionLogRow {
  user_id: string
  update: Uint8Array
}

export type ContentType = 'prose' | 'heading' | 'list' | 'tableText' | 'tableNumeric'

export type SurvivingByUser = Record<string, Partial<Record<ContentType, number>>>

export interface ClientIdConflict {
  kind: 'client_id_conflict'
  clientId: number
  userIds: string[]
}

export interface RebuildResult {
  doc: Y.Doc
  clientToUser: Map<number, string>
  warnings: ClientIdConflict[]
}

/** Key for surviving characters whose client never appeared in the log. */
export const UNATTRIBUTED = '(unattributed)'

/** The XmlFragment Tiptap's Collaboration extension binds to in this app. */
const FRAGMENT_NAME = 'default'

const TABLE_CELL_NODES = new Set(['tableCell', 'tableHeader'])
const LIST_NODES = new Set(['bulletList', 'orderedList', 'taskList'])
const NUMERIC_CELL = /^[\s$€£%+\-.,()\d]+$/

/**
 * Replays every row, in order, into a doc with gc disabled so deleted items
 * keep their IDs. Each struct's client is mapped to the row's user; a client
 * seen under two users keeps its first user and is reported as a warning.
 */
export function rebuild(rows: readonly AttributionLogRow[]): RebuildResult {
  const doc = new Y.Doc({ gc: false })
  const clientToUser = new Map<number, string>()
  const conflicts = new Map<number, Set<string>>()

  for (const row of rows) {
    Y.applyUpdate(doc, row.update)
    for (const struct of Y.decodeUpdate(row.update).structs) {
      const client = struct.id.client
      const existing = clientToUser.get(client)
      if (existing === undefined) {
        clientToUser.set(client, row.user_id)
      } else if (existing !== row.user_id) {
        const users = conflicts.get(client) ?? new Set([existing])
        users.add(row.user_id)
        conflicts.set(client, users)
      }
    }
  }

  const warnings = [...conflicts].map(([clientId, users]): ClientIdConflict => ({
    kind: 'client_id_conflict',
    clientId,
    userIds: [...users],
  }))
  return { doc, clientToUser, warnings }
}

/**
 * Counts each user's surviving characters per content type, using Yjs's
 * snapshot diff: against an empty snapshot, every visible character is
 * 'added', and computeYChange names the client that inserted it.
 */
export function survivingByUserAndType(doc: Y.Doc, clientToUser: ReadonlyMap<number, string>): SurvivingByUser {
  const result: SurvivingByUser = {}
  const current = Y.snapshot(doc)
  walkTexts(doc, (text, type) => {
    const delta = text.toDelta(current, Y.emptySnapshot, (changeType: string, id: Y.ID) => ({
      type: changeType,
      user: clientToUser.get(id.client),
    })) as Array<{ insert?: unknown; attributes?: { ychange?: { type: string; user?: string } } }>
    for (const op of delta) {
      const change = op.attributes?.ychange
      if (typeof op.insert !== 'string' || change?.type !== 'added') continue
      const user = change.user ?? UNATTRIBUTED
      const counts = (result[user] ??= {})
      counts[type] = (counts[type] ?? 0) + op.insert.length
    }
  })
  return result
}

/** Calls `visit` for every XmlText in the editor fragment, with its content type. */
export function walkTexts(doc: Y.Doc, visit: (text: Y.XmlText, type: ContentType) => void): void {
  const walk = (node: Y.XmlElement | Y.XmlFragment, ancestors: string[], cell: Y.XmlElement | null) => {
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlText) {
        visit(child, classify(ancestors, cell))
      } else if (child instanceof Y.XmlElement) {
        const name = child.nodeName
        walk(child, [...ancestors, name], cell ?? (TABLE_CELL_NODES.has(name) ? child : null))
      }
    }
  }
  walk(doc.getXmlFragment(FRAGMENT_NAME), [], null)
}

/** Which log row inserted each clock range, per client — built from the rows' own updates. */
export class InsertIndex {
  private readonly ranges = new Map<number, { start: number; end: number; logId: number }[]>()

  constructor(rows: readonly { id: number; update: Uint8Array }[]) {
    for (const row of rows) {
      for (const struct of Y.decodeUpdate(row.update).structs) {
        if (!(struct instanceof Y.Item)) continue
        const list = this.ranges.get(struct.id.client) ?? []
        list.push({ start: struct.id.clock, end: struct.id.clock + struct.length, logId: row.id })
        this.ranges.set(struct.id.client, list)
      }
    }
    for (const list of this.ranges.values()) list.sort((a, b) => a.start - b.start)
  }

  /** Splits [clock, clock + length) of a client into runs by inserting row. */
  split(client: number, clock: number, length: number): { logId: number | null; length: number }[] {
    const list = this.ranges.get(client) ?? []
    const out: { logId: number | null; length: number }[] = []
    let at = clock
    const end = clock + length
    for (const r of list) {
      if (r.end <= at) continue
      if (r.start >= end) break
      if (r.start > at) {
        out.push({ logId: null, length: r.start - at })
        at = r.start
      }
      const stop = Math.min(r.end, end)
      out.push({ logId: r.logId, length: stop - at })
      at = stop
    }
    if (at < end) out.push({ logId: null, length: end - at })
    return out
  }
}

/** A run of surviving characters inserted by one log row, in one content type. */
export interface SurvivingSegment {
  userId: string
  type: ContentType
  logId: number | null
  length: number
  text: string
  /** Yjs client and starting clock of the run, for exact per-character lookups. */
  client: number
  clock: number
}

/**
 * Every surviving character, split by the log row that inserted it. Yjs merges
 * consecutive items from one client, so the row comes from the clock ranges in
 * the rows' own updates, not from item boundaries. Totals per user and type
 * equal survivingByUserAndType (tested).
 */
export function survivingSegments(
  doc: Y.Doc,
  clientToUser: ReadonlyMap<number, string>,
  index: InsertIndex,
): SurvivingSegment[] {
  const out: SurvivingSegment[] = []
  walkTexts(doc, (text, type) => {
    for (let item = text._start; item; item = item.right) {
      if (item.deleted || !(item.content instanceof Y.ContentString)) continue
      const str = item.content.str
      let offset = 0
      for (const run of index.split(item.id.client, item.id.clock, item.length)) {
        out.push({
          userId: clientToUser.get(item.id.client) ?? UNATTRIBUTED,
          type,
          logId: run.logId,
          length: run.length,
          text: str.slice(offset, offset + run.length),
          client: item.id.client,
          clock: item.id.clock + offset,
        })
        offset += run.length
      }
    }
  })
  return out
}

function classify(ancestors: string[], cell: Y.XmlElement | null): ContentType {
  if (cell) {
    const text = cellText(cell)
    return /\d/.test(text) && NUMERIC_CELL.test(text) ? 'tableNumeric' : 'tableText'
  }
  if (ancestors.includes('heading')) return 'heading'
  if (ancestors.some((name) => LIST_NODES.has(name))) return 'list'
  return 'prose'
}

/** The cell's current plain text, without formatting marks. */
function cellText(cell: Y.XmlElement): string {
  let text = ''
  for (const child of cell.toArray()) {
    if (child instanceof Y.XmlText) {
      for (const op of child.toDelta() as Array<{ insert?: unknown }>) {
        if (typeof op.insert === 'string') text += op.insert
      }
    } else if (child instanceof Y.XmlElement) {
      text += cellText(child)
    }
  }
  return text
}
