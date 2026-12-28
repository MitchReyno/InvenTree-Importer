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
  | 'BatchRecords'
  | 'MediaSnapshot'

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
  stated_reason: 6,
  removed_versions: 6,
  batch_archived: 7,
  waiting_truncated: 7,
  undelivered: 9,
  moved_from: 9,
  moved_to: 9,
  lot_briefs: 9,
  blocks_approval: 10,
}

/** The values each read level added to a field an older build already reads. */
const VALUES_ADDED_AT: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  source_kind: { manufacturer_page: 6, datasheet: 6 },
  blocked_code: { unsupported_processing_input: 6, retained_evidence_required: 6 },
  waits_for: { notices_settling: 4 },
  group: { problem: 10 },
}

/** The record operations whose `base` a read level added; on others the field is older. */
const BASE_ADDED_AT: Readonly<Record<string, number>> = { set_name: 8, set_description: 8 }

/** The level that added a property of an object schema. */
function addedAt(name: string, properties: Record<string, unknown>) {
  const op = (properties.op as { const?: string } | undefined)?.const
  return (name === 'base' && op ? BASE_ADDED_AT[op] : ADDED_AT[name]) ?? 0
}

/** The schemas a build at `level` validates these reads with: today's, without later fields and values. */
function before(schema: unknown, level: number, property?: string): unknown {
  if (Array.isArray(schema)) {
    const values = property === undefined ? undefined : VALUES_ADDED_AT[property]
    return schema
      .filter((item: { const?: string } | null) => (values?.[item?.const ?? ''] ?? 0) <= level)
      .map((item: unknown) => before(item, level, property))
  }
  if (schema === null || typeof schema !== 'object') {
    return schema
  }
  return Object.fromEntries(
    Object.entries(schema).flatMap(([key, value]) => {
      if (key === 'properties') {
        const properties = value as Record<string, unknown>
        const kept = Object.entries(properties).filter(
          ([name]) => addedAt(name, properties) <= level,
        )
        return [
          [key, Object.fromEntries(kept.map(([name, item]) => [name, before(item, level, name)]))],
        ]
      }
      if (key === 'required' && Array.isArray(value)) {
        return [[key, value.filter((name: string) => (ADDED_AT[name] ?? 0) <= level)]]
      }
      return [[key, before(value, level, property)]]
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
