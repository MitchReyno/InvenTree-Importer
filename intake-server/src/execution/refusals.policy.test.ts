import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { assert, describe, test } from 'vitest'

/** The refusals Review shows by name. As a plain error, each would be answered as a server error. */
const REFUSED = [
  'create_not_recoverable',
  'deployment_binding_mismatch',
  'original_contribution_already_approved',
  'source_history_unsettled',
  'source_reserved',
]

describe('execution refusals', () => {
  test('each is thrown as a `Refusal` wherever it is thrown', () => {
    const source = readdirSync(import.meta.dirname, { withFileTypes: true, recursive: true })
      .filter((entry) => entry.isFile() && /(?<!\.test)\.ts$/.test(entry.name))
      .map((entry) => readFileSync(join(entry.parentPath, entry.name), 'utf8'))
      .join('\n')

    for (const code of REFUSED) {
      assert.include(source, `new Refusal(409, '${code}')`)
      assert.notInclude(source, `new Error('${code}')`)
    }
  })
})
