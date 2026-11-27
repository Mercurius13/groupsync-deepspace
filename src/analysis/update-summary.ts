/**
 * Per-update counts cached alongside each raw row in yjs_update_log.
 * Pure: depends only on yjs. The raw update stays the source of truth.
 */
import * as Y from 'yjs'

/** One update inserting at least this many characters is marked pasted. */
export const PASTE_THRESHOLD = 200

/**
 * The root map a .docx import writes an entry into, in the same transaction
 * as the imported content (P11). An update carrying such an entry is an import.
 */
export const IMPORTS_MAP = 'imports'

export interface UpdateSummary {
  /** Characters of inserted string content. */
  insertedChars: number
  /** Deleted clock units in the update's delete set (characters, for text). */
  deletedItems: number
  pasted: boolean
  /** The update carries an import marker: its text came from a .docx import. Imports are not "pasted". */
  imported: boolean
}

export function summarizeUpdate(update: Uint8Array): UpdateSummary {
  const { structs, ds } = Y.decodeUpdate(update)
  let insertedChars = 0
  let imported = false
  for (const struct of structs) {
    if (!(struct instanceof Y.Item)) continue
    if (struct.content instanceof Y.ContentString) insertedChars += struct.content.str.length
    // In a decoded (not yet integrated) update, a root-level entry's parent is the root's name.
    if ((struct.parent as unknown) === IMPORTS_MAP && struct.parentSub) imported = true
  }
  let deletedItems = 0
  for (const deletions of ds.clients.values()) {
    for (const deletion of deletions) deletedItems += deletion.len
  }
  return { insertedChars, deletedItems, pasted: !imported && insertedChars >= PASTE_THRESHOLD, imported }
}
