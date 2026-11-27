/**
 * Calls a server action with the session's bearer token. Resolves to the
 * action's data; throws with the action's own refusal text otherwise.
 */
import { getAuthToken } from 'deepspace'

export async function callAction<T>(name: string, params: Record<string, unknown> = {}): Promise<T> {
  const token = await getAuthToken()
  const res = await fetch(`/api/actions/${encodeURIComponent(name)}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(params),
  })
  const body = (await res.json().catch(() => null)) as
    { success: true; data: T } | { success: false; error?: string } | { error?: string } | null
  if (!res.ok || !body || !('success' in body) || !body.success) {
    throw new Error((body && 'error' in body && body.error) || `Request failed (${res.status})`)
  }
  return body.data
}
