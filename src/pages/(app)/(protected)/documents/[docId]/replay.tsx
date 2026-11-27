/**
 * Replay player (CLAUDE.md §5): a group document rebuilt from its attribution
 * log, one logged edit at a time (typing appears letter by letter), from an
 * empty page. Teachers and the admin only, after the group submits — the log
 * route enforces that; this page just renders.
 *
 * - The whole replay lasts at most 30 s at 1× (playbackPlan); 4× and 16× are faster.
 * - The log streams in page by page; the player works while the rest loads.
 * - "Colour by author" tints every character by who wrote it (moved text by
 *   its original author, as in the report).
 * - Deep link: /documents/:docId/replay?t=<ms> opens at the last edit at or before t.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useParams, useSearchParams } from 'react-router-dom'
import { getAuthToken, getUserColor } from 'deepspace'
import { Extension, useEditor, type Editor } from '@tiptap/react'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node as PMNode } from '@tiptap/pm/model'
import { ArrowLeft, Pause, Play, SkipBack, SkipForward } from 'lucide-react'
import * as Y from 'yjs'
import type { LogRow } from '@/analysis/report'
import { playbackPlan, Replay, ReplayCursor } from '@/analysis/replay'
import { callAction } from '@/lib/call-action'
import { fromBase64 } from '@/lib/base64'
import { usePeople } from '@/components/PersonName'
import { documentExtensions } from '../editor/useDocEditor'
import { DocEditorSurface } from '../editor/DocEditorSurface'
import '../documents-ui.css'

const SPEEDS = [1, 4, 16] as const
const PAGE = 1000

type WireRow = Omit<LogRow, 'update'> & { update: string }

/** Reads the log page by page, handing each page over as it arrives. */
async function streamLog(docId: string, onPage: (rows: LogRow[], done: boolean) => void, isLive: () => boolean) {
  const token = await getAuthToken()
  let after = 0
  for (;;) {
    const res = await fetch(`/api/docs/${encodeURIComponent(docId)}/log?after=${after}&limit=${PAGE}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
    if (res.status === 403 || res.status === 401) throw new Error('FORBIDDEN')
    if (!res.ok) throw new Error(`Could not load the edit history (${res.status})`)
    const page = (await res.json()) as { rows: WireRow[]; nextAfter: number }
    if (!isLive()) return
    const done = page.rows.length < PAGE
    onPage(
      page.rows.map((r) => ({ ...r, update: fromBase64(r.update) })),
      done,
    )
    if (done) return
    after = page.nextAfter
  }
}

const when = (ms: number) => new Date(ms).toLocaleString()

/**
 * Keeps ?t= in the address bar in step with the player, so the URL can be
 * shared, without a router navigation (the player re-renders on every step,
 * and navigating while the lazily loaded route settles can bounce the page).
 */
function replaceTimeInUrl(at: number | null) {
  const url = new URL(window.location.href)
  if (at === null) url.searchParams.delete('t')
  else url.searchParams.set('t', String(at))
  window.history.replaceState(window.history.state, '', url)
}

export default function ReplayPage() {
  const { docId = '' } = useParams()
  const [search] = useSearchParams()
  const [replay, setReplay] = useState<Replay | null>(null)
  const [version, setVersion] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [groupName, setGroupName] = useState<string | null>(null)
  const [finalizedAt, setFinalizedAt] = useState<number | null>(null)
  // A deep link waits for the whole log, so ?t= lands on the exact edit; otherwise play while it streams.
  const deepLink = useMemo(() => {
    const t = search.get('t')
    return t && /^\d+$/.test(t) ? Number(t) : null
    // Only the first load reads ?t=; later URL updates come from the player itself.
  }, [docId])

  useEffect(() => {
    let live = true
    let r: Replay | null = null
    setReplay(null)
    setError(null)
    setLoading(true)
    const pending: LogRow[] = []
    streamLog(
      docId,
      (rows, done) => {
        if (deepLink !== null && !done) {
          pending.push(...rows)
          return
        }
        const all = pending.length ? [...pending.splice(0), ...rows] : rows
        if (!r) {
          r = new Replay(all)
          setReplay(r)
        } else {
          r.append(all)
          setVersion((v) => v + 1)
        }
        if (done) setLoading(false)
      },
      () => live,
    ).catch((err: unknown) => {
      if (!live) return
      const msg = err instanceof Error ? err.message : ''
      setError(
        msg === 'FORBIDDEN'
          ? 'The replay is available to the section’s teachers once the group has submitted.'
          : msg || 'Could not load the edit history.',
      )
    })
    callAction<{ groupName: string; finalizedAt: number | null }>('document-assignment', { documentId: docId })
      .then((t) => {
        if (!live) return
        setGroupName(t.groupName)
        setFinalizedAt(t.finalizedAt)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [docId, deepLink])

  const initialRow = useMemo(() => {
    if (!replay) return -1
    return deepLink === null ? replay.rowCount - 1 : replay.rowAtTime(deepLink)
  }, [replay])

  return (
    <div
      className="documents-feature-scope flex h-full flex-col overflow-hidden"
      style={{ backgroundColor: 'var(--documents-el-bg)', color: 'var(--documents-el-text)' }}
    >
      <header
        className="flex shrink-0 flex-wrap items-center gap-3 border-b px-3 py-3 sm:px-4"
        style={{ borderColor: 'var(--documents-el-line)', backgroundColor: 'var(--documents-el-surface)' }}
      >
        <Link
          to={`/documents/${docId}`}
          className="rounded-lg p-1.5 hover:bg-black/[0.04] dark:hover:bg-white/[0.06]"
          style={{ color: 'var(--documents-el-muted)' }}
          title="Back to the document"
        >
          <ArrowLeft className="h-4 w-4" />
        </Link>
        <h1 className="text-sm font-semibold">Replay{groupName ? ` — ${groupName}` : ''}</h1>
        {replay && loading ? (
          <span className="text-xs" style={{ color: 'var(--documents-el-muted)' }} data-testid="replay-loading-more">
            Loading more history… ({replay.rowCount} edits so far)
          </span>
        ) : null}
      </header>

      {error ? (
        <p className="p-6 text-sm" style={{ color: 'var(--documents-el-muted)' }} data-testid="replay-error">
          {error}
        </p>
      ) : !replay ? (
        <p className="p-6 text-sm" style={{ color: 'var(--documents-el-muted)' }}>
          Loading the edit history…
        </p>
      ) : replay.rowCount === 0 ? (
        <p className="p-6 text-sm" style={{ color: 'var(--documents-el-muted)' }} data-testid="replay-empty">
          {finalizedAt
            ? `Grades were finalised on ${when(finalizedAt)} and the keystroke history was deleted, so there is nothing to replay.`
            : 'Nobody has edited this document yet.'}
        </p>
      ) : (
        <Player replay={replay} version={version} initialRow={initialRow} onPosition={replaceTimeInUrl} />
      )}
    </div>
  )
}

type Runs = { color: string; length: number }[] | null

function Player({
  replay,
  version,
  initialRow,
  onPosition,
}: {
  replay: Replay
  /** Bumps when streamed rows are appended. */
  version: number
  initialRow: number
  onPosition: (at: number | null) => void
}) {
  const { nameOf } = usePeople()
  const cursorRef = useRef<ReplayCursor | null>(null)
  if (!cursorRef.current) {
    cursorRef.current = new ReplayCursor(replay)
    cursorRef.current.seekRow(initialRow)
  }
  const cursor = cursorRef.current
  const [row, setRow] = useState(cursor.row)
  // The editor is bound to a mirror, never to the cursor's own doc: the
  // binding can write back when it normalises content, and the cursor's doc
  // must hold exactly what the log says.
  const [doc, setDoc] = useState<Y.Doc>(() => mirrorOf(cursor.doc))
  const [playing, setPlaying] = useState(false)
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>(1)
  const [colourByAuthor, setColourByAuthor] = useState(true)
  const [runs, setRuns] = useState<Runs>(null)
  const last = replay.rowCount - 1
  void version

  const seekRow = useCallback(
    (target: number) => {
      const kind = cursor.seekRow(target)
      if (kind === 'rebuilt') setDoc(mirrorOf(cursor.doc))
      else if (kind === 'advanced') for (const r of cursor.lastApplied) Y.applyUpdate(doc, r.update)
      setRow(cursor.row)
    },
    [cursor, doc],
  )

  // Colour runs follow what is on screen.
  useEffect(() => {
    setRuns(
      colourByAuthor
        ? replay.authorRuns(cursor.doc).map((r) => ({ color: getUserColor(r.userId), length: r.length }))
        : null,
    )
  }, [row, doc, colourByAuthor, replay, cursor])

  // Keep ?t= in step with what is on screen, so the URL is always shareable.
  useEffect(() => {
    if (playing) return
    onPosition(row < 0 ? 0 : replay.rows[row]!.created_at)
  }, [row, playing])

  useEffect(() => {
    if (!playing) return
    if (row >= last) {
      setPlaying(false)
      return
    }
    const { delayMs, rowsPerTick } = playbackPlan(replay.rowCount, speed)
    const id = window.setTimeout(() => seekRow(Math.min(last, row + rowsPerTick)), delayMs)
    return () => window.clearTimeout(id)
  }, [playing, row, speed, last, replay, seekRow])

  const togglePlay = () => {
    if (!playing && row >= last) seekRow(-1) // play again from the empty page
    setPlaying((p) => !p)
  }

  const frame = replay.frameOfRow(row)
  const current = row >= 0 ? replay.rows[row]! : null
  const authors = useMemo(() => [...new Set(replay.frames.map((f) => f.userId))], [replay, version])
  const stepFrame = (delta: number) => {
    setPlaying(false)
    const target = Math.max(-1, Math.min(replay.frames.length - 1, frame + delta))
    seekRow(replay.lastRowOfFrame(target))
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        className="shrink-0 space-y-3 border-b px-3 py-3 sm:px-4"
        style={{ borderColor: 'var(--documents-el-line)' }}
        data-testid="replay-controls"
      >
        <div className="flex flex-wrap items-center gap-2">
          <IconButton title="Back one burst" onClick={() => stepFrame(-1)} disabled={row < 0}>
            <SkipBack className="h-4 w-4" />
          </IconButton>
          <button
            type="button"
            onClick={togglePlay}
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-medium text-white"
            style={{ backgroundColor: 'var(--documents-el-accent)' }}
            data-testid="replay-play"
          >
            {playing ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
            {playing ? 'Pause' : 'Play'}
          </button>
          <IconButton title="Forward one burst" onClick={() => stepFrame(1)} disabled={row >= last}>
            <SkipForward className="h-4 w-4" />
          </IconButton>
          <div
            className="ml-1 inline-flex overflow-hidden rounded-full border"
            style={{ borderColor: 'var(--documents-el-line)' }}
          >
            {SPEEDS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => setSpeed(s)}
                aria-pressed={speed === s}
                className="px-2.5 py-1 text-xs font-medium"
                style={
                  speed === s
                    ? { backgroundColor: 'var(--documents-el-accent)', color: 'white' }
                    : { color: 'var(--documents-el-muted)' }
                }
              >
                {s}×
              </button>
            ))}
          </div>
          <label
            className="ml-1 inline-flex items-center gap-1.5 text-xs"
            style={{ color: 'var(--documents-el-muted)' }}
          >
            <input
              type="checkbox"
              checked={colourByAuthor}
              onChange={(e) => setColourByAuthor(e.target.checked)}
              data-testid="replay-colour"
            />
            Colour by author
          </label>
          <p className="ml-auto text-sm" data-testid="replay-now">
            {current ? (
              <>
                <span className="font-medium" style={{ color: getUserColor(current.user_id) }}>
                  {nameOf(current.user_id)}
                </span>{' '}
                <span style={{ color: 'var(--documents-el-muted)' }}>· {when(current.created_at)}</span>
              </>
            ) : (
              <span style={{ color: 'var(--documents-el-muted)' }}>Empty page — before the first edit</span>
            )}
          </p>
        </div>

        <input
          type="range"
          min={-1}
          max={last}
          value={row}
          onChange={(e) => {
            setPlaying(false)
            seekRow(Number(e.target.value))
          }}
          className="w-full"
          aria-label="Replay position"
          data-testid="replay-scrubber"
        />

        <div className="flex h-3 w-full overflow-hidden rounded-sm" data-testid="replay-timeline" aria-hidden>
          {replay.frames.map((f) => (
            <button
              key={f.index}
              type="button"
              tabIndex={-1}
              title={`${nameOf(f.userId)} · ${when(f.startAt)}`}
              onClick={() => {
                setPlaying(false)
                seekRow(replay.lastRowOfFrame(f.index))
              }}
              className="h-full min-w-px"
              style={{
                flexGrow: f.rows.length,
                backgroundColor: getUserColor(f.userId),
                opacity: f.index <= frame ? 1 : 0.3,
              }}
            />
          ))}
        </div>

        <div className="flex flex-wrap gap-3 text-xs" style={{ color: 'var(--documents-el-muted)' }}>
          <span>
            Edit {row + 1} of {last + 1} · the full replay takes at most {Math.round(30 / speed)} s
          </span>
          {authors.map((a) => (
            <span key={a} className="inline-flex items-center gap-1">
              <span className="h-2 w-2 rounded-full" style={{ backgroundColor: getUserColor(a) }} />
              {nameOf(a)}
            </span>
          ))}
        </div>
      </div>

      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <ReplayDocument key={docKey(doc)} doc={doc} runs={runs} />
      </div>
    </div>
  )
}

function mirrorOf(source: Y.Doc): Y.Doc {
  const mirror = new Y.Doc()
  Y.applyUpdate(mirror, Y.encodeStateAsUpdate(source))
  return mirror
}

/** Remount the read-only editor whenever the cursor swaps in a rebuilt doc. */
const docKeys = new WeakMap<Y.Doc, number>()
let nextDocKey = 0
function docKey(doc: Y.Doc): number {
  let k = docKeys.get(doc)
  if (k === undefined) docKeys.set(doc, (k = nextDocKey++))
  return k
}

const authorKey = new PluginKey<DecorationSet>('replayAuthorColours')

/** Inline decorations from author runs; nothing at all if the text doesn't line up exactly. */
function authorDecorations(doc: PMNode, runs: Runs): DecorationSet {
  if (!runs) return DecorationSet.empty
  const total = runs.reduce((n, r) => n + r.length, 0)
  let textLength = 0
  doc.descendants((node) => {
    if (node.isText) textLength += node.text!.length
  })
  if (total !== textLength) return DecorationSet.empty
  const decos: Decoration[] = []
  let run = 0
  let used = 0
  doc.descendants((node, pos) => {
    if (!node.isText) return
    let offset = 0
    const len = node.text!.length
    while (offset < len && run < runs.length) {
      const take = Math.min(len - offset, runs[run]!.length - used)
      decos.push(
        Decoration.inline(pos + offset, pos + offset + take, {
          style: `background-color: color-mix(in srgb, ${runs[run]!.color} 22%, transparent)`,
        }),
      )
      offset += take
      used += take
      if (used === runs[run]!.length) {
        run++
        used = 0
      }
    }
  })
  return DecorationSet.create(doc, decos)
}

const AuthorColours = Extension.create({
  name: 'replayAuthorColours',
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key: authorKey,
        state: {
          init: () => DecorationSet.empty,
          apply: (tr, old) => {
            const runs = tr.getMeta(authorKey) as Runs | undefined
            if (runs !== undefined) return authorDecorations(tr.doc, runs)
            return old.map(tr.mapping, tr.doc)
          },
        },
        props: { decorations: (state) => authorKey.getState(state) },
      }),
    ]
  },
})

function ReplayDocument({ doc, runs }: { doc: Y.Doc; runs: Runs }) {
  const extensions = useMemo(() => [...documentExtensions(doc.getXmlFragment('default')), AuthorColours], [doc])
  const editor = useEditor(
    {
      editable: false,
      immediatelyRender: false,
      extensions,
      editorProps: { attributes: { class: 'documents-tiptap-editor', 'data-testid': 'replay-document' } },
    },
    [extensions],
  )
  useEffect(() => {
    if (editor && !editor.isDestroyed) applyRuns(editor, runs)
  }, [editor, runs])
  return editor ? (
    <DocEditorSurface editor={editor} />
  ) : (
    <p className="p-6 text-sm" style={{ color: 'var(--documents-el-muted)' }}>
      Rendering…
    </p>
  )
}

function applyRuns(editor: Editor, runs: Runs) {
  editor.view.dispatch(editor.state.tr.setMeta(authorKey, runs).setMeta('addToHistory', false))
}

function IconButton({
  title,
  onClick,
  disabled,
  children,
}: {
  title: string
  onClick: () => void
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
      className="rounded-full p-1.5 hover:bg-black/[0.04] disabled:opacity-40 dark:hover:bg-white/[0.06]"
      style={{ color: 'var(--documents-el-muted)' }}
    >
      {children}
    </button>
  )
}
