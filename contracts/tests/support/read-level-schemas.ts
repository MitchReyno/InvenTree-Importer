/**
 * A schema as builds below read level 3 had it: today's, without `crashed` among the stopped
 * causes and without a continuation's `lot_group`, the two things level 3 added.
 */
export function beforeCrashVocabulary(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema
      .filter(
        (item) =>
          !(item && typeof item === 'object' && (item as { const?: unknown }).const === 'crashed'),
      )
      .map(beforeCrashVocabulary)
  }
  if (schema === null || typeof schema !== 'object') {
    return schema
  }
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, value]) => {
      if (key === 'properties') {
        const { lot_group: _added, ...kept } = value as Record<string, unknown>
        return [[key, beforeCrashVocabulary(kept)]]
      }
      return [[key, beforeCrashVocabulary(value)]]
    }),
  )
}
