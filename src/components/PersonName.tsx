/**
 * How people appear everywhere in GroupSync: "First Last" (from profiles,
 * falling back to the sign-in name), optionally with a role, never an id.
 * Clicking opens their profile with email, fetched by the person-get action.
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useQuery, useUserLookup } from 'deepspace'
import { Modal } from '@/components/ui'
import { callAction } from '@/lib/call-action'
import type { PersonView } from '@/actions/people'

type Profile = { userId: string; firstName?: string; lastName?: string }

export function usePeople() {
  const { records } = useQuery<Profile>('profiles')
  const { getName } = useUserLookup()
  const names = useMemo(() => {
    const map = new Map<string, string>()
    for (const r of records) {
      const full = [r.data.firstName, r.data.lastName].filter(Boolean).join(' ').trim()
      if (full) map.set(r.data.userId, full)
    }
    return map
  }, [records])
  const nameOf = useCallback(
    (userId: string) => names.get(userId) || getName(userId) || 'Unnamed user',
    [names, getName],
  )
  return { nameOf }
}

const roleLabel = { teacher: 'Teacher', student: 'Student', admin: 'Department admin' } as const

export function PersonName({
  userId,
  role,
}: {
  userId: string
  role?: 'teacher' | 'student' | 'admin'
}) {
  const { nameOf } = usePeople()
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        className="font-medium text-foreground underline-offset-2 hover:underline"
        onClick={() => setOpen(true)}
        data-testid="person-name"
      >
        {nameOf(userId)}
      </button>
      {role ? <span className="ml-1 text-muted-foreground">({roleLabel[role]})</span> : null}
      {open ? <PersonDialog userId={userId} onClose={() => setOpen(false)} /> : null}
    </>
  )
}

/** Comma-separated clickable names. */
export function PeopleList({ userIds, role }: { userIds: string[]; role?: 'teacher' | 'student' }) {
  if (userIds.length === 0) return <span className="text-muted-foreground">nobody yet</span>
  return (
    <>
      {userIds.map((id, i) => (
        <span key={id}>
          {i > 0 ? ', ' : null}
          <PersonName userId={id} role={role} />
        </span>
      ))}
    </>
  )
}

function PersonDialog({ userId, onClose }: { userId: string; onClose: () => void }) {
  const [person, setPerson] = useState<PersonView | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    callAction<PersonView>('person-get', { userId })
      .then((p) => live && setPerson(p))
      .catch((err: unknown) => live && setError(err instanceof Error ? err.message : 'Could not load profile'))
    return () => {
      live = false
    }
  }, [userId])
  return (
    <Modal open onClose={onClose} size="sm">
      <Modal.Header>
        <Modal.Title>{person?.name ?? 'Profile'}</Modal.Title>
      </Modal.Header>
      <Modal.Body className="space-y-3 text-sm" data-testid="person-dialog">
        {error ? <p className="text-muted-foreground">{error}</p> : null}
        {!person && !error ? <p className="text-muted-foreground">Loading…</p> : null}
        {person ? (
          <>
            <p>
              <span className="text-muted-foreground">Email: </span>
              <a className="underline" href={`mailto:${person.email}`} data-testid="person-email">
                {person.email}
              </a>
            </p>
            {person.isDepartmentAdmin ? <p>Department admin</p> : null}
            {person.sharedSections.length ? (
              <ul className="space-y-1">
                {person.sharedSections.map((s) => (
                  <li key={s.label}>
                    {s.label} — <span className="capitalize">{s.role}</span>
                  </li>
                ))}
              </ul>
            ) : null}
          </>
        ) : null}
      </Modal.Body>
    </Modal>
  )
}
