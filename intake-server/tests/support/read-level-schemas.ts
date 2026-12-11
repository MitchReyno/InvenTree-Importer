import { Ajv2020 } from 'ajv/dist/2020.js'
import { schemas, validInt64 } from '@invimport/contracts'

type Read = 'AgentSessionList' | 'ProcessingSnapshot' | 'SessionHistory'

/**
 * A schema as builds below read level 3 had it: today's, without `crashed` among the stopped
 * causes and without a continuation's `lot_group`, the two things level 3 added.
 * `tests/unit/local/api/read-level-schemas.test.ts` checks the result against the schemas `origin/main` shipped
 * at levels 1 and 2 (`tests/fixtures/level-1-session-continuation.schema.json`,
 * `tests/fixtures/level-2-reads.schema.json`).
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

const ajv = new Ajv2020({ strict: false, allErrors: false })
ajv.addFormat('int64', validInt64)
const validators = new Map<Read, ReturnType<typeof ajv.compile>>()

/**
 * The errors a level-2 build, as shipped on `origin/main`, finds in a read's response; empty when
 * it takes it. A level-1 build reads the same continuation vocabulary.
 */
export function beforeCrashIssues(name: Read, value: unknown) {
  let validate = validators.get(name)
  if (!validate) {
    validate = ajv.compile(
      beforeCrashVocabulary(JSON.parse(JSON.stringify(schemas[name]))) as object,
    )
    validators.set(name, validate)
  }
  return validate(value) ? [] : (validate.errors ?? [])
}
