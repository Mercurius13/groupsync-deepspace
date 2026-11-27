/**
 * GroupSync's department admin is the app owner and nobody else (CLAUDE.md
 * §2). A user promoted to the platform `admin` role with useUsers().setRole
 * is not a department admin: every GroupSync action and group-doc check goes
 * through this function, never through resolveAppRole.
 */

export function isDepartmentAdmin(env: { OWNER_USER_ID?: string }, userId: string): boolean {
  return Boolean(env.OWNER_USER_ID) && userId === env.OWNER_USER_ID
}
