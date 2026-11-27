/**
 * The one email → user id lookup, used by the staff-only actions that add a
 * student to a section, assign or replace a teacher, and list invites. Reads
 * the users collection RBAC-off, so every caller does its own role check.
 */

import type { ActionResult, ActionTools } from 'deepspace/worker'

export type UserLookup = { found: false } | { found: true; userId: string }

type UserRow = { email?: string }

/**
 * The email → user id lookup itself, shared with the section teacher
 * assignment action so the app has exactly one user lookup. Callers own the
 * authorization check: this reads the users collection RBAC-off.
 */
export async function findUserIdByEmail(
  tools: ActionTools,
  rawEmail: string,
): Promise<ActionResult<UserLookup>> {
  // The room stores emails lowercased (registerUser), so exact equality on the
  // normalized input is the whole match.
  const email = rawEmail.trim().toLowerCase()
  const users = await tools.query<UserRow>('users', { where: { email }, limit: 1 })
  if (!users.success) return { success: false, error: 'User lookup failed' }
  const match = users.data.records[0]
  return { success: true, data: match ? { found: true, userId: match.recordId } : { found: false } }
}
