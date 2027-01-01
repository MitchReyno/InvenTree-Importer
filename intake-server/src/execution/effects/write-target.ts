/** The record named by one field of a journalled request, if it names one. */
function named(specification: unknown, field: 'updatedPk' | 'linkedPk'): string | null {
  if (typeof specification !== 'object' || specification === null) {
    return null
  }
  const value = (specification as Record<string, unknown>)[field]
  return typeof value === 'string' ? value : null
}

/** Whether a write updates a record InvenTree already holds, rather than adding or linking one. */
export function isUpdate(specification: unknown) {
  return named(specification, 'updatedPk') !== null
}

/**
 * The one record a write can have changed, whatever came back: the record an update was sent to
 * or the item a `/4` link names. Null for a create or upload, whose record only its reply names.
 */
export function writeTarget(specification: unknown): string | null {
  return named(specification, 'updatedPk') ?? named(specification, 'linkedPk')
}
