/**
 * True when the signed-in user teaches at least one section or is the
 * department admin. UI-only (hides the Groups tab); actions enforce access.
 */
import { useEffect, useState } from 'react'
import { useUser } from 'deepspace'
import { callAction } from './call-action'
import { useMe } from './use-me'

const cache = new Map<string, boolean>()

export function useIsStaff(): boolean {
  const { user } = useUser()
  const id = user?.id ?? ''
  const [teaches, setTeaches] = useState(() => cache.get(id) ?? false)

  useEffect(() => {
    if (!id) return
    let live = true
    callAction<{ sections: { role: string }[] }>('my-sections')
      .then((d) => {
        const value = d.sections.some((s) => s.role === 'teacher')
        cache.set(id, value)
        if (live) setTeaches(value)
      })
      .catch(() => {})
    return () => {
      live = false
    }
  }, [id])

  const { isDepartmentAdmin } = useMe()
  return isDepartmentAdmin || teaches
}
