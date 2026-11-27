/**
 * Move detection: text that was deleted from the document and later inserted
 * again (cut + paste, drag a paragraph, undo of a deletion) is a *move*, not
 * new writing. Yjs gives re-inserted text new items owned by whoever pasted
 * it, so without this a student who moves a teammate's paragraph would be
 * credited with it, and moving your own paragraph would count as a paste.
 *
 * Pure: reads only the rows' own updates.
 */
import * as Y from 'yjs'

/** Re-inserted chunks shorter than this are treated as fresh writing (a word retyped is not a move). */
export const MIN_MOVE_CHUNK = 10

interface Piece {
  clock: number
  str: string
}

interface DeletionText {
  logId: number
  text: string
  /** Original author of each character of `text`. */
  authors: string[]
  /** Characters already matched by a later re-insertion. */
  consumed: boolean[]
}

export interface MoveInfo {
  /** Characters of this row that re-insert previously deleted text. */
  movedChars: number
  /** Original authors of the moved characters. */
  authors: Record<string, number>
}

export interface MoveAnalysis {
  /** Per inserting row. */
  moves: Map<number, MoveInfo>
  /**
   * Exact original author of every moved character, by Yjs client and clock
   * of the re-inserted character. Characters not listed are not moves.
   */
  movedCharAuthor: (client: number, clock: number) => string | undefined
  /** Per deleting row: characters it deleted that were later re-inserted, by original author. */
  movedOut: Map<number, Record<string, number>>
}

export function detectMoves(
  rows: readonly { id: number; update: Uint8Array }[],
  clientToUser: ReadonlyMap<number, string>,
): MoveAnalysis {
  const pieces = new Map<number, Piece[]>()
  const deletions: DeletionText[] = []
  const moves = new Map<number, MoveInfo>()
  const movedOut = new Map<number, Record<string, number>>()
  // client → clock → original author, for re-inserted characters.
  const charAuthors = new Map<number, Map<number, string>>()

  for (const row of rows) {
    const decoded = Y.decodeUpdate(row.update)
    // 1. Remember what this row inserted, so later deletions can be read back as text.
    const chunks: { str: string; client: number; clock: number }[] = []
    for (const s of decoded.structs) {
      if (s instanceof Y.Item && s.content instanceof Y.ContentString) {
        const list = pieces.get(s.id.client) ?? []
        list.push({ clock: s.id.clock, str: s.content.str })
        pieces.set(s.id.client, list)
        chunks.push({ str: s.content.str, client: s.id.client, clock: s.id.clock })
      }
    }

    // 2. Does any inserted chunk re-insert text deleted earlier? Most recent deletion first.
    const info: MoveInfo = { movedChars: 0, authors: {} }
    /** Marks deletion chars [at, at+len) as re-inserted at chunk offset `into`. */
    const take = (
      del: DeletionText,
      at: number,
      len: number,
      chunk: { client: number; clock: number },
      into: number,
    ) => {
      const out = movedOut.get(del.logId) ?? {}
      const byClock = charAuthors.get(chunk.client) ?? new Map<number, string>()
      for (let i = 0; i < len; i++) {
        del.consumed[at + i] = true
        const author = del.authors[at + i]!
        info.authors[author] = (info.authors[author] ?? 0) + 1
        out[author] = (out[author] ?? 0) + 1
        byClock.set(chunk.clock + into + i, author)
      }
      charAuthors.set(chunk.client, byClock)
      movedOut.set(del.logId, out)
      info.movedChars += len
    }
    for (const chunk of chunks) {
      if (chunk.str.length < MIN_MOVE_CHUNK) continue
      let left = chunk.str
      for (let d = deletions.length - 1; d >= 0 && left.length >= MIN_MOVE_CHUNK; d--) {
        const del = deletions[d]!
        // The pasted chunk is part of a deletion (cut a paragraph, paste it back)…
        const at = findUnconsumed(del, left)
        if (at >= 0) {
          take(del, at, left.length, chunk, chunk.str.length - left.length)
          left = ''
          break
        }
        // …or a whole deletion is inside the pasted chunk (pasted with extra text around it).
        const inside = left.indexOf(del.text)
        if (!del.consumed.some(Boolean) && inside >= 0) {
          take(del, 0, del.text.length, chunk, chunk.str.length - left.length + inside)
          // Blank the matched span (same length) so offsets of later matches stay right.
          left = left.slice(0, inside) + '\u0000'.repeat(del.text.length) + left.slice(inside + del.text.length)
        }
      }
    }
    if (info.movedChars > 0) moves.set(row.id, info)

    // 3. Remember the text this row deleted: one entry per deleted run of one client. A delete
    //    set lists runs by client, not in document order, so a re-insertion that spans several
    //    writers is matched run by run (the "whole deletion inside the chunk" branch above).
    for (const [client, ranges] of decoded.ds.clients) {
      const author = clientToUser.get(client) ?? '(unattributed)'
      for (const r of ranges) {
        const text = textAt(pieces.get(client) ?? [], r.clock, r.len)
        if (text.length >= MIN_MOVE_CHUNK) {
          deletions.push({
            logId: row.id,
            text,
            authors: new Array<string>(text.length).fill(author),
            consumed: new Array<boolean>(text.length).fill(false),
          })
        }
      }
    }
  }
  return {
    moves,
    movedOut,
    movedCharAuthor: (client, clock) => charAuthors.get(client)?.get(clock),
  }
}

/** First index where `chunk` occurs in the deletion without overlapping already-matched text. */
function findUnconsumed(del: DeletionText, chunk: string): number {
  let from = 0
  for (;;) {
    const at = del.text.indexOf(chunk, from)
    if (at < 0) return -1
    let free = true
    for (let i = at; i < at + chunk.length; i++) {
      if (del.consumed[i]) {
        free = false
        break
      }
    }
    if (free) return at
    from = at + 1
  }
}

/** The string content of [clock, clock + len) of one client, from the pieces its rows inserted. */
function textAt(list: readonly Piece[], clock: number, len: number): string {
  let out = ''
  const end = clock + len
  for (const p of list) {
    const pEnd = p.clock + p.str.length
    if (pEnd <= clock || p.clock >= end) continue
    out += p.str.slice(Math.max(0, clock - p.clock), Math.min(p.str.length, end - p.clock))
  }
  return out
}
