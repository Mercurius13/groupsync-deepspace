/**
 * P11: import a .docx into the group document. The file is converted in the
 * browser (mammoth → HTML; nothing is uploaded anywhere), then inserted in ONE
 * Yjs transaction together with an entry in the doc's `imports` map. The
 * server sees that marker in the update and logs the row as imported, so the
 * text is credited to the importer only, as imported (weighted less than
 * typed writing).
 */
import { useRef, useState } from 'react'
import type { Editor } from '@tiptap/react'
import type * as Y from 'yjs'
import { FileUp } from 'lucide-react'
import { IMPORTS_MAP } from '@/analysis/update-summary'

const MAX_BYTES = 5 * 1024 * 1024

export function ImportDocx({ editor, doc }: { editor: Editor; doc: Y.Doc }) {
  const input = useRef<HTMLInputElement>(null)
  const [status, setStatus] = useState<string | null>(null)

  const onFile = async (file: File | undefined) => {
    if (!file) return
    if (!file.name.toLowerCase().endsWith('.docx')) return setStatus('Choose a .docx file.')
    if (file.size > MAX_BYTES) return setStatus('That file is larger than 5 MB.')
    setStatus('Importing…')
    try {
      const mammoth = await import('mammoth')
      const { value: html } = await mammoth.convertToHtml({ arrayBuffer: await file.arrayBuffer() })
      if (!html.trim()) return setStatus('No text found in that file.')
      doc.transact(() => {
        editor.chain().focus('end').insertContent(html).run()
        doc.getMap(IMPORTS_MAP).set(crypto.randomUUID(), Date.now())
      })
      setStatus(`Imported “${file.name}”. It counts as imported text, credited to you only.`)
    } catch {
      setStatus('That file could not be read as a Word document.')
    } finally {
      if (input.current) input.current.value = ''
    }
  }

  return (
    <span className="inline-flex items-center gap-2">
      <input
        ref={input}
        type="file"
        accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        className="hidden"
        onChange={(e) => void onFile(e.target.files?.[0])}
        data-testid="import-docx-input"
      />
      <button
        type="button"
        onClick={() => input.current?.click()}
        className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
        style={{ borderColor: 'var(--documents-el-line)', color: 'var(--documents-el-text)' }}
        title="Import a Word document. Imported text is credited to you only and counts less than typed writing."
        data-testid="import-docx"
      >
        <FileUp className="h-3.5 w-3.5" />
        Import .docx
      </button>
      {status ? (
        <span className="text-xs" style={{ color: 'var(--documents-el-muted)' }} data-testid="import-docx-status">
          {status}
        </span>
      ) : null}
    </span>
  )
}
