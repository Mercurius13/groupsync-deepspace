/**
 * Display names. The platform's `users.name` is system-managed (reset from
 * the sign-in profile on every connect), so first/last names live here.
 * Everyone signed in reads them — names are what the UI shows instead of ids.
 * Emails are NOT here; they come from the person-get action.
 */
import type { CollectionSchema } from 'deepspace/schema'

export const profilesSchema: CollectionSchema = {
  name: 'profiles',
  columns: [
    { name: 'userId', storage: 'text', interpretation: 'plain', required: true, userBound: true, immutable: true },
    { name: 'firstName', storage: 'text', interpretation: 'plain', maxLength: 60 },
    { name: 'lastName', storage: 'text', interpretation: 'plain', maxLength: 60 },
  ],
  ownerField: 'userId',
  uniqueOn: ['userId'],
  permissions: {
    viewer: { read: true, create: true, update: 'own', delete: false },
    member: { read: true, create: true, update: 'own', delete: false },
    admin: { read: true, create: true, update: 'own', delete: false },
  },
}
