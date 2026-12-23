import { Ajv2020 } from 'ajv/dist/2020.js'
import { schemas, validInt64 } from '@invimport/contracts'

type Read =
  | 'AgentSessionList'
  | 'ProcessingSnapshot'
  | 'SessionHistory'
  | 'HeaderWork'
  | 'BatchAttention'
  | 'ProcessingActivity'
  | 'BatchActivity'

/**
 * The fields each read level added. Checked against `origin/main`'s generated OpenAPI when each
 * level was added: every component was equal once that level's fields were taken out.
 */
const ADDED_AT: Readonly<Record<string, number>> = {
  continuation: 1,
  match_work: 2,
  match_batches: 2,
  parked: 2,
  resume_unavailable: 2,
  archived_batch: 2,
  authorship: 4,
  cited_observations: 4,
  revision_source: 4,
  change_kinds: 4,
  batch_archived: 6,
  waiting_truncated: 6,
}

/** The schemas a build at `level` validates these reads with: today's, without later fields. */
function before(schema: unknown, level: number): unknown {
  if (Array.isArray(schema)) {
    return schema.map((item: unknown) => before(item, level))
  }
  if (schema === null || typeof schema !== 'object') {
    return schema
  }
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, value]) => {
      if (key === 'properties') {
        const kept = Object.entries(value as Record<string, unknown>).filter(
          ([name]) => (ADDED_AT[name] ?? 0) <= level,
        )
        return [[key, before(Object.fromEntries(kept), level)]]
      }
      if (key === 'required' && Array.isArray(value)) {
        return [[key, value.filter((name: string) => (ADDED_AT[name] ?? 0) <= level)]]
      }
      return [[key, before(value, level)]]
    }),
  )
}

const ajv = new Ajv2020({ strict: false, allErrors: false })
ajv.addFormat('int64', validInt64)
const validators = new Map<string, ReturnType<typeof ajv.compile>>()

/** The errors a build at `level` finds in a read's response; empty when it takes it. */
export function olderBuildIssues(name: Read, value: unknown, level: number) {
  let validate = validators.get(`${name}@${level}`)
  if (!validate) {
    validate = ajv.compile(before(JSON.parse(JSON.stringify(schemas[name])), level) as object)
    validators.set(`${name}@${level}`, validate)
  }
  return validate(value) ? [] : (validate.errors ?? [])
}

/** The errors a build from before read levels finds in a read's response. */
export function levelZeroIssues(name: Read, value: unknown) {
  return olderBuildIssues(name, value, 0)
}
