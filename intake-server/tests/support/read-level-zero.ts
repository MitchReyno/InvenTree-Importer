import { Ajv2020 } from 'ajv/dist/2020.js'
import { schemas, validInt64 } from '@invimport/contracts'

type Read = 'AgentSessionList' | 'ProcessingSnapshot' | 'SessionHistory'

/**
 * The schemas a build from before read levels validates these reads with: today's, without
 * `continuation`. Checked against `origin/main`'s generated OpenAPI when read levels were added
 * (every component equal once `continuation` is taken out); the field is the only one added.
 */
function withoutContinuation(schema: unknown): unknown {
  if (Array.isArray(schema)) {
    return schema.map(withoutContinuation)
  }
  if (schema === null || typeof schema !== 'object') {
    return schema
  }
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, value]) => {
      if (key === 'properties') {
        const { continuation: _dropped, ...kept } = value as Record<string, unknown>
        return [[key, withoutContinuation(kept)]]
      }
      if (key === 'required' && Array.isArray(value)) {
        return [[key, value.filter((name) => name !== 'continuation')]]
      }
      return [[key, withoutContinuation(value)]]
    }),
  )
}

const ajv = new Ajv2020({ strict: false, allErrors: false })
ajv.addFormat('int64', validInt64)
const validators = new Map<Read, ReturnType<typeof ajv.compile>>()

/** The errors a build from before read levels finds in a read's response; empty when it takes it. */
export function levelZeroIssues(name: Read, value: unknown) {
  let validate = validators.get(name)
  if (!validate) {
    validate = ajv.compile(withoutContinuation(JSON.parse(JSON.stringify(schemas[name]))) as object)
    validators.set(name, validate)
  }
  return validate(value) ? [] : (validate.errors ?? [])
}
