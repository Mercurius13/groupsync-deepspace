/**
 * Navigation Config
 *
 * Add one entry per nav item. Routes are handled by generouted
 * (file-based routing in src/pages/), this just controls what
 * appears in the navigation bar.
 */

import type { Role } from './constants'

export interface NavItem {
  path: string
  label: string
  roles?: Role[]
  devOnly?: boolean
  /** Only for section teachers and the department admin (see useIsStaff). */
  staffOnly?: boolean
  /** Only for the department admin (the app owner; see useMe). */
  adminOnly?: boolean
}

export const nav: NavItem[] = [
  // Profile is the default page (/home forwards to it).
  { path: '/profile', label: 'Profile' },
  // The /api-status debug page still exists — add
  // `{ path: '/api-status', label: 'API Status', devOnly: true }` to surface it.
  // ── Features add nav items below this line ──
  { path: '/documents', label: 'Documents' },
  { path: '/sections', label: 'My sections' },
  { path: '/groups', label: 'Groups', staffOnly: true },
  { path: '/admin', label: 'Admin', adminOnly: true },
]
