import { describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { rebuild, survivingByUserAndType, type AttributionLogRow } from './attribution'
import { PASTE_THRESHOLD, summarizeUpdate } from './update-summary'

/** A user's editor: a Y.Doc whose local updates become that user's log rows. */
function editor(userId: string, clientId: number, rows: AttributionLogRow[]): Y.Doc {
  const doc = new Y.Doc()
  doc.clientID = clientId
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin !== 'remote') rows.push({ user_id: userId, update })
  })
  return doc
}

function sync(from: Y.Doc, to: Y.Doc) {
  Y.applyUpdate(to, Y.encodeStateAsUpdate(from, Y.encodeStateVector(to)), 'remote')
}

function paragraph(text: string): Y.XmlElement {
  const p = new Y.XmlElement('paragraph')
  const t = new Y.XmlText()
  t.insert(0, text)
  p.insert(0, [t])
  return p
}

function cell(text: string): Y.XmlElement {
  const c = new Y.XmlElement('tableCell')
  c.insert(0, [paragraph(text)])
  return c
}

describe('survivingByUserAndType', () => {
  it('attributes surviving prose and table cells after another user edits', () => {
    const rows: AttributionLogRow[] = []
    const alice = editor('alice', 1, rows)
    const bob = editor('bob', 2, rows)

    alice.transact(() => {
      const row = new Y.XmlElement('tableRow')
      row.insert(0, [cell('Revenue'), cell('1,250.50')])
      const table = new Y.XmlElement('table')
      table.insert(0, [row])
      alice.getXmlFragment('default').insert(0, [paragraph('Alice intro paragraph.'), table])
    })
    sync(alice, bob)

    const text = (bob.getXmlFragment('default').get(0) as Y.XmlElement).get(0) as Y.XmlText
    text.delete(0, 6)
    text.insert(text.length, ' Bob adds this.')

    const { doc, clientToUser, warnings } = rebuild(rows)
    expect(warnings).toEqual([])
    expect(survivingByUserAndType(doc, clientToUser)).toEqual({
      alice: { prose: 16, tableText: 7, tableNumeric: 8 },
      bob: { prose: 15 },
    })
  })

  it('classifies headings and list items', () => {
    const rows: AttributionLogRow[] = []
    const alice = editor('alice', 1, rows)
    alice.transact(() => {
      const heading = new Y.XmlElement('heading')
      const h = new Y.XmlText()
      h.insert(0, 'Intro')
      heading.insert(0, [h])
      const item = new Y.XmlElement('listItem')
      item.insert(0, [paragraph('point')])
      const list = new Y.XmlElement('bulletList')
      list.insert(0, [item])
      alice.getXmlFragment('default').insert(0, [heading, list])
    })
    const { doc, clientToUser } = rebuild(rows)
    expect(survivingByUserAndType(doc, clientToUser)).toEqual({ alice: { heading: 5, list: 5 } })
  })
})

describe('rebuild', () => {
  it('warns when one clientID appears under two users', () => {
    const rows: AttributionLogRow[] = []
    const shared = editor('alice', 7, rows)
    shared.getXmlFragment('default').insert(0, [paragraph('one')])
    rows.push({ ...rows[0]!, user_id: 'bob' })

    expect(rebuild(rows).warnings).toEqual([{ kind: 'client_id_conflict', clientId: 7, userIds: ['alice', 'bob'] }])
  })
})

describe('update log listener', () => {
  /**
   * Mirrors AppYjsRoom: one row per 'update' event the server doc emits while
   * applying a client's update.
   */
  function serverDoc() {
    const doc = new Y.Doc()
    const logged: ReturnType<typeof summarizeUpdate>[] = []
    doc.on('update', (update: Uint8Array) => logged.push(summarizeUpdate(update)))
    return { doc, logged }
  }

  it('logs a duplicate or replayed update zero additional times', () => {
    const client = new Y.Doc()
    const updates: Uint8Array[] = []
    client.on('update', (u: Uint8Array) => updates.push(u))
    const t = client.getXmlFragment('default')
    t.insert(0, [paragraph('hello world')])
    ;((t.get(0) as Y.XmlElement).get(0) as Y.XmlText).delete(0, 6)

    const { doc, logged } = serverDoc()
    for (const u of updates) Y.applyUpdate(doc, u, 'remote')
    expect(logged).toHaveLength(2)

    for (const u of updates) Y.applyUpdate(doc, u, 'remote')
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(client), 'remote')
    expect(logged).toHaveLength(2)
  })

  it('marks an update pasted at the threshold, not below it', () => {
    const below = new Y.Doc()
    below.getText('t').insert(0, 'x'.repeat(PASTE_THRESHOLD - 1))
    const at = new Y.Doc()
    at.getText('t').insert(0, 'x'.repeat(PASTE_THRESHOLD))

    expect(summarizeUpdate(Y.encodeStateAsUpdate(below)).pasted).toBe(false)
    expect(summarizeUpdate(Y.encodeStateAsUpdate(at))).toEqual({
      insertedChars: PASTE_THRESHOLD,
      deletedItems: 0,
      pasted: true,
      imported: false,
    })
  })
})
