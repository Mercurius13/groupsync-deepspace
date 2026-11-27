/**
 * Test harness: a group editing one document the way GroupSync does.
 *
 * - `Room` mirrors AppYjsRoom: it applies a writer's update with the sender
 *   as current user and logs one yjs_update_log row per applied update
 *   (counts from summarizeUpdate). Updates from someone who can't write are
 *   dropped before apply, like the base YjsRoom does for viewers.
 * - `Editor` is one browser: a Yjs client edited through Tiptap's real
 *   binding (`updateYFragment`) with the real StarterKit schema, so the
 *   document structure is exactly what the app's editor produces.
 *
 * Test-only; the analysis modules themselves import only yjs.
 */

import * as Y from 'yjs'
import { getSchema, type JSONContent } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TaskItem, TaskList } from '@tiptap/extension-list'
import { TableKit } from '@tiptap/extension-table'
import { updateYFragment, yDocToProsemirrorJSON } from '@tiptap/y-tiptap'
import type { Schema } from '@tiptap/pm/model'
import { IMPORTS_MAP, summarizeUpdate } from '../update-summary'
import type { LogRow } from '../report'

/** The editor's schema, tables included (useDocEditor's documentExtensions). */
export const schema: Schema = getSchema([StarterKit, TaskList, TaskItem, TableKit])

/** Mon 30 Nov 2026, 10:00 in New York (EST, UTC−5). */
export const MONDAY_10AM = Date.UTC(2026, 10, 30, 15, 0)
export const HOUR = 3600_000
export const DAY = 24 * HOUR

export class Room {
  readonly doc = new Y.Doc()
  readonly rows: LogRow[] = []
  readonly editors: Editor[] = []
  now = MONDAY_10AM
  private currentUser: string | null = null
  private currentOffline = false
  private nextId = 1

  constructor() {
    this.doc.on('update', (update: Uint8Array) => {
      if (!this.currentUser) return
      const s = summarizeUpdate(update)
      this.rows.push({
        id: this.nextId++,
        user_id: this.currentUser,
        update,
        inserted_chars: s.insertedChars,
        deleted_items: s.deletedItems,
        pasted: s.pasted && !this.currentOffline ? 1 : 0,
        imported: s.imported ? 1 : 0,
        offline: this.currentOffline ? 1 : 0,
        bytes: update.byteLength,
        created_at: this.now,
      })
    })
  }

  /** A client's update reaching the room. */
  receive(from: Editor, update: Uint8Array, opts: { catchUp?: boolean } = {}) {
    if (!from.canWrite) return
    this.currentUser = from.userId
    this.currentOffline = opts.catchUp ?? false
    try {
      Y.applyUpdate(this.doc, update, 'remote')
    } finally {
      this.currentUser = null
      this.currentOffline = false
    }
    if (from.online) for (const e of this.editors) if (e !== from && e.online) e.receiveRemote(update)
  }

  join(userId: string, clientId: number, opts: { canWrite?: boolean } = {}): Editor {
    const editor = new Editor(this, userId, clientId, opts.canWrite ?? true)
    this.editors.push(editor)
    return editor
  }

  at(ms: number): this {
    this.now = ms
    return this
  }

  advance(ms: number): this {
    this.now += ms
    return this
  }

  /** The room's document as the editor would render it. */
  json(): JSONContent {
    return yDocToProsemirrorJSON(this.doc, 'default') as JSONContent
  }
}

type Run = { ch: string; marks?: JSONContent['marks'] }

export class Editor {
  readonly doc = new Y.Doc()
  online = true
  private readonly meta = { mapping: new Map(), isOMark: new Map() }
  private pendingWhileOffline: Uint8Array[] = []

  constructor(
    private readonly room: Room,
    readonly userId: string,
    clientId: number,
    readonly canWrite: boolean,
  ) {
    this.doc.clientID = clientId
    Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(room.doc), 'remote')
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === 'remote') return
      if (this.online) this.room.receive(this, update)
      else this.pendingWhileOffline.push(update)
    })
  }

  receiveRemote(update: Uint8Array) {
    Y.applyUpdate(this.doc, update, 'remote')
  }

  /** Go offline; edits queue locally until reconnect (sync step 2 sends them). */
  disconnect() {
    this.online = false
  }

  reconnect() {
    this.online = true
    // Catch up with the room, then send everything the room lacks in one update.
    Y.applyUpdate(this.doc, Y.encodeStateAsUpdate(this.room.doc, Y.encodeStateVector(this.doc)), 'remote')
    const missing = Y.encodeStateAsUpdate(this.doc, Y.encodeStateVector(this.room.doc))
    this.pendingWhileOffline = []
    // Like the real client: offline edits arrive in the reconnect catch-up (sync step 2).
    this.room.receive(this, missing, { catchUp: true })
  }

  json(): JSONContent {
    return yDocToProsemirrorJSON(this.doc, 'default') as JSONContent
  }

  /** One editor transaction: the binding turns the new document into one Yjs update. */
  edit(change: (doc: JSONContent) => void) {
    const next = structuredClone(this.json())
    next.content ??= []
    change(next)
    const node = schema.nodeFromJSON(next)
    node.check()
    this.doc.transact(() => updateYFragment(this.doc, this.doc.getXmlFragment('default'), node, this.meta), 'editor')
  }

  /** Appends a top-level block (heading, paragraph, list…). */
  addBlock(block: JSONContent) {
    this.edit((doc) => doc.content!.push(block))
  }

  /** Types `text` at the end of text block `n` (document order), one keystroke per update. */
  type(n: number, text: string, msPerKey = 150) {
    for (const ch of text) {
      this.room.advance(msPerKey)
      this.edit((doc) => {
        const runs = runsOf(textBlocks(doc)[n]!)
        runs.push({ ch })
        setRuns(textBlocks(doc)[n]!, runs)
      })
    }
  }

  /** Pastes `text` at the end of text block `n` as one update. */
  paste(n: number, text: string) {
    this.room.advance(400)
    this.edit((doc) => {
      const runs = runsOf(textBlocks(doc)[n]!)
      for (const ch of text) runs.push({ ch })
      setRuns(textBlocks(doc)[n]!, runs)
    })
  }

  /** Deletes characters [from, to) of text block `n`, one backspace per update. */
  backspace(n: number, from: number, to: number, msPerKey = 120) {
    for (let i = to; i > from; i--) {
      this.room.advance(msPerKey)
      this.edit((doc) => {
        const runs = runsOf(textBlocks(doc)[n]!)
        runs.splice(i - 1, 1)
        setRuns(textBlocks(doc)[n]!, runs)
      })
    }
  }

  /** A .docx import (P11): appends blocks and writes the import marker in the same transaction. */
  importBlocks(blocks: JSONContent[]) {
    this.room.advance(500)
    const next = structuredClone(this.json())
    next.content = [...(next.content ?? []), ...blocks]
    const node = schema.nodeFromJSON(next)
    this.doc.transact(() => {
      updateYFragment(this.doc, this.doc.getXmlFragment('default'), node, this.meta)
      this.doc.getMap(IMPORTS_MAP).set(`import-${this.room.now}`, this.room.now)
    }, 'editor')
  }

  /** Selects [from, to) of text block `n` and deletes it as one update. */
  cut(n: number, from: number, to: number) {
    this.room.advance(300)
    this.edit((doc) => {
      const runs = runsOf(textBlocks(doc)[n]!)
      runs.splice(from, to - from)
      setRuns(textBlocks(doc)[n]!, runs)
    })
  }
}

/** Blocks whose children are text (paragraph, heading…), in document order. */
export function textBlocks(doc: JSONContent): JSONContent[] {
  const out: JSONContent[] = []
  const walk = (node: JSONContent) => {
    const type = node.type ? schema.nodes[node.type] : undefined
    if (type?.isTextblock) out.push(node)
    else for (const child of node.content ?? []) walk(child)
  }
  walk(doc)
  return out
}

function runsOf(block: JSONContent): Run[] {
  const runs: Run[] = []
  for (const child of block.content ?? []) {
    if (child.type === 'text') for (const ch of child.text ?? '') runs.push({ ch, marks: child.marks })
  }
  return runs
}

function setRuns(block: JSONContent, runs: Run[]) {
  const content: JSONContent[] = []
  for (const run of runs) {
    const last = content.at(-1)
    if (last && JSON.stringify(last.marks ?? null) === JSON.stringify(run.marks ?? null)) last.text += run.ch
    else content.push({ type: 'text', text: run.ch, ...(run.marks ? { marks: run.marks } : {}) })
  }
  if (content.length) block.content = content
  else delete block.content
}

export const heading = (text: string, level = 1): JSONContent => ({
  type: 'heading',
  attrs: { level },
  ...(text ? { content: [{ type: 'text', text }] } : {}),
})
export const paragraph = (text = ''): JSONContent => ({
  type: 'paragraph',
  ...(text ? { content: [{ type: 'text', text }] } : {}),
})
/** A table; the first row is header cells. */
export const table = (...rows: string[][]): JSONContent => ({
  type: 'table',
  content: rows.map((cells, r) => ({
    type: 'tableRow',
    content: cells.map((t) => ({ type: r === 0 ? 'tableHeader' : 'tableCell', content: [paragraph(t)] })),
  })),
})
export const bulletList = (...items: string[]): JSONContent => ({
  type: 'bulletList',
  content: items.map((t) => ({ type: 'listItem', content: [paragraph(t)] })),
})

/** The document's text blocks as plain strings, e.g. for asserting a replay frame. */
export function blockTexts(doc: JSONContent): string[] {
  return textBlocks(doc).map((b) => runsOf(b).map((r) => r.ch).join(''))
}
