/**
 * User-id lists stored as a JSON array in a text column (documents.editors,
 * documents.collaborators, sections.teacherIds). Malformed values read as
 * empty so access checks fail closed.
 */

export function parseIdList(raw: unknown): string[] {
  if (typeof raw !== 'string' || !raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === 'string') : []
  } catch {
    return []
  }
}

export function serializeIdList(ids: Iterable<string>): string {
  return JSON.stringify([...new Set(ids)])
}
