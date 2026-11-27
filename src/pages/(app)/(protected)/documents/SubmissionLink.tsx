/**
 * Header link from a group document to its assignment page, where the group
 * submits. Students see "Go to submission" (or "Submitted"); teachers and the
 * admin see "Back to assignment".
 */
import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { PlayCircle, Send } from 'lucide-react'
import { callAction } from '@/lib/call-action'

interface Target {
  sectionId: string
  assignmentId: string
  groupName: string
  submittedAt: number | null
  isMember: boolean
}

export function SubmissionLink({ documentId }: { documentId: string }) {
  const [target, setTarget] = useState<Target | null>(null)

  useEffect(() => {
    let live = true
    callAction<Target>('document-assignment', { documentId })
      .then((t) => live && setTarget(t))
      .catch(() => live && setTarget(null))
    return () => {
      live = false
    }
  }, [documentId])

  if (!target) return null
  const label = target.isMember ? (target.submittedAt ? 'Submitted — view' : 'Go to submission') : 'Back to assignment'
  const pill =
    'inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors hover:bg-black/[0.04] dark:hover:bg-white/[0.06]'
  return (
    <>
      {!target.isMember && target.submittedAt ? (
        <Link
          to={`/documents/${documentId}/replay`}
          className={pill}
          style={{ borderColor: 'var(--documents-el-line)', color: 'var(--documents-el-text)' }}
          data-testid="open-replay"
        >
          <PlayCircle className="h-3.5 w-3.5" />
          Replay
        </Link>
      ) : null}
      <Link
        to={`/sections/${target.sectionId}/assignments/${target.assignmentId}`}
        className={pill}
        style={{ borderColor: 'var(--documents-el-line)', color: 'var(--documents-el-text)' }}
        data-testid="go-to-submission"
        title={`${target.groupName} — submit from the assignment page`}
      >
        <Send className="h-3.5 w-3.5" />
        {label}
      </Link>
    </>
  )
}
