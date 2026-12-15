import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { Ajv2020 } from 'ajv/dist/2020.js'

import { validate, validationIssues } from '../../../src/index.ts'

// Its own file, so this process has validated nothing before the injected failure.
test('a failure registering shared schemas falls back to the original schema', () => {
  const original = Ajv2020.prototype.addSchema
  let generated = 0
  let failedId: string | undefined
  const addSchema = mock.method(
    Ajv2020.prototype,
    'addSchema',
    function (this: Ajv2020, ...args: Parameters<Ajv2020['addSchema']>) {
      // ajv registers its meta-schemas through this too; count only the generated ids.
      const schema = args[0] as { $id?: string; properties?: Record<string, unknown> }
      if (schema.$id?.startsWith('urn:bench-intake:schema:')) {
        generated += 1
        // Both contracts embed the Match binding. Its registration order may change.
        if (
          schema.properties?.part_subject_id &&
          schema.properties?.operator &&
          schema.properties?.draft
        ) {
          failedId = schema.$id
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
  assert.ok(generated > 1 && failedId, 'the injected failure followed a successful registration')

  // A later contract reaching the failed schema registers it this time and compiles from it.
  const retried: string[] = []
  const registerAgain = mock.method(
    Ajv2020.prototype,
    'addSchema',
    function (this: Ajv2020, ...args: Parameters<Ajv2020['addSchema']>) {
      const result = original.apply(this, args)
      retried.push(String((args[0] as { $id?: unknown })?.$id))
      return result
    },
  )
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
    assert.throws(() => validate('SealedMatch', {}), /invalid_contract/)
  } finally {
    compile.mock.restore()
    registerAgain.mock.restore()
  }
  assert.ok(failedId && retried.includes(failedId), 'the failed schema was registered on retry')
  assert.ok(sharedCompiles > 0, 'the later contract compiled from its shared form')
  validate('Health', { status: 'ok', api_version: 'bench-intake-app/1' })
  assert.deepEqual(
    validationIssues('Health', { status: 'ok', api_version: 'bench-intake-app/1' }),
    [],
  )
})
