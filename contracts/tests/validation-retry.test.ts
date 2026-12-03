import { test, mock } from 'node:test'
import assert from 'node:assert/strict'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { validate, validationIssues } from '../src/index.ts'

// Its own file, so this process has validated nothing before the injected failure.
test('a failure registering shared schemas falls back to the original schema', () => {
  const original = Ajv2020.prototype.addSchema
  let generated = 0
  const addSchema = mock.method(
    Ajv2020.prototype,
    'addSchema',
    function (this: Ajv2020, ...args: Parameters<Ajv2020['addSchema']>) {
      // ajv registers its meta-schemas through this too; count only the generated ids.
      if (String((args[0] as { $id?: unknown })?.$id).startsWith('urn:bench-intake:schema:')) {
        generated += 1
        if (generated === 2) {
          throw new Error('injected_registration_failure')
        }
      }
      return original.apply(this, args)
    },
  )
  try {
    // The contract still gets the original schema's verdict, not the injected error.
    assert.throws(() => validate('ProcessingInputV7', {}), /invalid_contract/)
  } finally {
    addSchema.mock.restore()
  }
  assert.equal(generated, 2, 'the failure came after one shared schema was registered')

  // Later contracts still compile from their shared form, reusing what was registered.
  const originalCompile = Ajv2020.prototype.compile
  let sharedCompiles = 0
  const compile = mock.method(
    Ajv2020.prototype,
    'compile',
    function (this: Ajv2020, ...args: Parameters<Ajv2020['compile']>) {
      const validator = originalCompile.apply(this, args)
      if (JSON.stringify(args[0]).includes('urn:bench-intake:schema:')) {
        sharedCompiles += 1
      }
      return validator
    },
  )
  try {
    assert.throws(() => validate('SessionEnvelope', {}), /invalid_contract/)
  } finally {
    compile.mock.restore()
  }
  assert.ok(sharedCompiles > 0, 'a later contract compiled from its shared form')
  validate('Health', { status: 'ok', api_version: 'bench-intake-app/1' })
  assert.deepEqual(
    validationIssues('Health', { status: 'ok', api_version: 'bench-intake-app/1' }),
    [],
  )
})
