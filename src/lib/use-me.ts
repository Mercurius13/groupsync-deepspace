/**
 * The signed-in user's GroupSync roles, from the `me` action: department
 * admin (the app owner only) and designated teacher. Never derived from the
 * platform `role`, which can be stale. UI-only — every action re-checks.
 */
import { useEffect, useState } from 'react'
import { useUser } from 'deepspace'
import { callAction } from './call-action'

export interface Me {
  isDepartmentAdmin: boolean
  isTeacher: boolean
}

const cache = new Map<string, Me>()
const NONE: Me = { isDepartmentAdmin: false, isTeacher: false }

export function useMe(): Me & { loaded: boolean } {
  const { user } = useUser()
  const id = user?.id ?? ''
  const [me, setMe] = useState<Me | null>(() => cache.get(id) ?? null)

  useEffect(() => {
    if (!id) return
    let live = true
    callAction<Me>('me')
      .then((value) => {
        cache.set(id, value)
        if (live) setMe(value)
      })
      .catch(() => live && setMe(NONE))
    return () => {
      live = false
    }
  }, [id])

  return { ...(me ?? NONE), loaded: me !== null }
}
