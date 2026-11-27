/** The caller's sections, from the my-sections action (membership rows are self-only). */

import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { buttonVariants } from '@/components/ui'
import { callAction } from '@/lib/call-action'
import type { SectionSummary } from '@/actions/org'

export default function MySectionsPage() {
  const [sections, setSections] = useState<SectionSummary[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    let live = true
    callAction<{ sections: SectionSummary[] }>('my-sections')
      .then((data) => live && setSections(data.sections))
      .catch((err: unknown) => live && setError(err instanceof Error ? err.message : 'Could not load sections'))
    return () => {
      live = false
    }
  }, [])

  return (
    <div className="min-h-full text-foreground">
      <div className="mx-auto max-w-2xl px-4 py-10 sm:px-6">
        <div className="flex items-center justify-between gap-4">
          <h1 className="text-2xl font-semibold tracking-tight">My sections</h1>
          <Link to="/join" className={buttonVariants({ variant: 'secondary' })}>
            Join a section
          </Link>
        </div>
        {error ? <p className="mt-6 text-sm text-destructive">{error}</p> : null}
        {sections === null && !error ? <p className="mt-6 text-sm text-muted-foreground">Loading…</p> : null}
        {sections?.length === 0 ? (
          <p className="mt-6 text-sm text-muted-foreground">You aren't in any sections yet.</p>
        ) : null}
        <ul className="mt-6 space-y-3">
          {sections?.map((s) => (
            <li key={s.sectionId}>
              <Link
                to={`/sections/${s.sectionId}`}
                className="block rounded-lg border border-border p-4 hover:bg-accent"
                data-testid="my-section"
              >
                <span className="font-medium">
                  {s.course ? `${s.course.code} ${s.course.title}` : 'Course'} — {s.term} {s.name}
                </span>
                <span className="ml-2 text-sm capitalize text-muted-foreground">{s.role}</span>
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  )
}
