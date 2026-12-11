import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { validInt64 } from '@invimport/contracts'
import { PACKAGE_ROOT } from './paths.ts'

type Read = 'AgentSessionList' | 'ProcessingSnapshot' | 'SessionHistory'

/**
 * The three reads' schemas as `origin/main` shipped them at read level 2, recorded with the
 * contract test that checks today's schemas reduce to them
 * (`contracts/tests/contract/local/read-level-schemas.test.ts`).
 */
const SHIPPED = join(
  PACKAGE_ROOT,
  '..',
  'contracts',
  'tests',
  'fixtures',
  'level-2-reads.schema.json',
)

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
    const shipped = JSON.parse(readFileSync(SHIPPED, 'utf8')) as Record<Read, object>
    validate = ajv.compile(shipped[name])
    validators.set(name, validate)
  }
  return validate(value) ? [] : (validate.errors ?? [])
}
