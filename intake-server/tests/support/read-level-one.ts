import { Ajv2020 } from 'ajv/dist/2020.js'
import { schemas, validInt64 } from '@invimport/contracts'

type Read = 'AgentSessionList' | 'ProcessingSnapshot' | 'SessionHistory'

/**
 * The schemas a level-1 build validates these reads with: today's, without `crashed` among the
 * stopped causes and without `lot_group`, the two things level 2 added to a continuation.
 * `tests/read-level-one-schema.test.ts` checks the result against `origin/main`'s generated
 * continuation schema from before level 2 (`tests/fixtures/level-1-session-continuation.schema.json`).
 */
export function levelOne(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema
      .filter(
        (item) =>
          !(item && typeof item === 'object' && (item as { const?: unknown }).const === 'crashed'),
      )
      .map(levelOne)
  }
  if (schema === null || typeof schema !== 'object') {
    return schema
  }
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, value]) => {
      if (key === 'properties') {
        const { lot_group: _added, ...kept } = value as Record<string, unknown>
        return [[key, levelOne(kept)]]
      }
      return [[key, levelOne(value)]]
    }),
  )
}

const ajv = new Ajv2020({ strict: false, allErrors: false })
ajv.addFormat('int64', validInt64)
const validators = new Map<Read, ReturnType<typeof ajv.compile>>()

/** The errors a level-1 build finds in a read's response; empty when it takes it. */
export function levelOneIssues(name: Read, value: unknown) {
  let validate = validators.get(name)
  if (!validate) {
    validate = ajv.compile(levelOne(JSON.parse(JSON.stringify(schemas[name]))) as object)
    validators.set(name, validate)
  }
  return validate(value) ? [] : (validate.errors ?? [])
}
