/**
 * Documents feature — record schemas
 *
 * `documents`: collaborative documents with optional folder placement.
 * `doc_folders`: user-owned folders for library organization.
 */

import type { CollectionSchema } from 'deepspace/schema'

const folderPermissions = {
  viewer: {
    read: true,
    create: false,
    update: false,
    delete: false,
  },
  member: {
    read: true,
    create: true,
    update: true,
    delete: 'own',
  },
  admin: { read: true, create: true, update: true, delete: true },
} as const

export const docFoldersSchema: CollectionSchema = {
  name: 'doc_folders',
  columns: [
    { name: 'name', storage: 'text', interpretation: 'plain', required: true },
    {
      name: 'ownerId',
      storage: 'text',
      interpretation: 'plain',
      required: true,
      userBound: true,
      immutable: true,
    },
  ],
  ownerField: 'ownerId',
  permissions: folderPermissions,
}

export const documentsSchema: CollectionSchema = {
  name: 'documents',
  columns: [
    { name: 'title', storage: 'text', interpretation: 'plain', required: true },
    { name: 'content', storage: 'text', interpretation: 'plain' },
    {
      name: 'ownerId',
      storage: 'text',
      interpretation: 'plain',
      required: true,
      userBound: true,
      immutable: true,
    },
    { name: 'collaborators', storage: 'text', interpretation: 'plain' },
    { name: 'editors', storage: 'text', interpretation: 'plain' },
    { name: 'folderId', storage: 'text', interpretation: 'plain' },
    /**
     * Set by the group-create action for group docs (GroupSync P2). Immutable,
     * so a doc can't be turned into a personal doc — whose owner would then
     * get write access through the documents feature's owner rule.
     */
    { name: 'groupId', storage: 'text', interpretation: 'plain', immutable: true },
  ],
  ownerField: 'ownerId',
  collaboratorsField: 'collaborators',
  // GroupSync: every document is a group doc, created and updated only by
  // the group actions. No role writes through RBAC — so a teacher who owns a
  // group doc's record can't rename or delete it either.
  permissions: {
    viewer: { read: 'collaborator', create: false, update: false, delete: false },
    member: { read: 'collaborator', create: false, update: false, delete: false },
    admin: { read: true, create: false, update: false, delete: false },
  },
}

/** Pass into `schemas` with spread: `[...documentsCollections, ...]` */
// Folders were removed from the UI; their schema stays defined but unregistered.
export const documentsCollections: CollectionSchema[] = [documentsSchema]
