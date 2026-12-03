import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { validate, validationIssues } from '../src/index.ts'

// Its own file, so this process has validated nothing before the injected failure.
test('a failure while registering shared schemas leaves the next validation to start again', () => {
  const original = Ajv2020.prototype.addSchema
  let calls = 0
  const addSchema = mock.method(
    Ajv2020.prototype,
    'addSchema',
    function (this: Ajv2020, ...args: Parameters<Ajv2020['addSchema']>) {
      calls += 1
      if (calls === 2) {
        throw new Error('injected_registration_failure')
      }
      return original.apply(this, args)
    },
  )
  try {
    assert.throws(() => validate('Health', {}), /injected_registration_failure/)
  } finally {
    addSchema.mock.restore()
  }

  assert.throws(() => validate('Health', {}), /invalid_contract/)
  assert.deepEqual(
    validationIssues('Health', { status: 'ok', api_version: 'bench-intake-app/1' }),
    [],
  )
})
