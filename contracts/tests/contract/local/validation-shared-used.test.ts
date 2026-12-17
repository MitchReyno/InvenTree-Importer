import { assert } from '@invimport/test-kit/assert'
import { test, vi } from 'vitest'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { schemas, validate } from '../../../src/index.ts'

const SHARED_ID = 'urn:bench-intake:schema:'

// Its own file, so neither contract has been compiled before. These are the slow compiles that
// ran inside agent tool-call transactions; each must use its shared form, never the original.
for (const name of ['SessionEnvelope', 'SessionStageProposeArgs'] as const) {
  test(`${name} validates through its shared form`, () => {
    const original = Ajv2020.prototype.compile
    const compiled: unknown[] = []
    const compile = vi.spyOn(Ajv2020.prototype, 'compile').mockImplementation(function (
      this: Ajv2020,
      ...args: Parameters<Ajv2020['compile']>
    ) {
      const validator = original.apply(this, args)
      compiled.push(args[0])
      return validator
    })
    try {
      // `validate` runs only the validator production chose, accepted value or not.
      assert.throws(() => validate(name, null), /invalid_contract/)
    } finally {
      compile.mockRestore()
    }
    assert.ok(!compiled.includes(schemas[name]), 'compiled the original schema')
    assert.ok(
      compiled.some((schema) => JSON.stringify(schema).includes(`"$ref":"${SHARED_ID}`)),
      'compiled no shared form',
    )
  })
}
