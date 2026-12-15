import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { Ajv2020 } from 'ajv/dist/2020.js'

import { conforms, schemas, validationIssues } from '../../../src/index.ts'

// Its own file, so nothing has compiled `SessionStageProposeArgs` before.
test('conforms rejects with the shared validator alone; only listing issues compiles the inlined one', () => {
  const original = Ajv2020.prototype.compile
  const compiled: unknown[] = []
  const compile = mock.method(
    Ajv2020.prototype,
    'compile',
    function (this: Ajv2020, ...args: Parameters<Ajv2020['compile']>) {
      compiled.push(args[0])
      return original.apply(this, args)
    },
  )
  try {
    assert.equal(conforms('SessionStageProposeArgs', {}), false)
    assert.equal(conforms('SessionStageProposeArgs', { nope: 1 }), false)
    // The shared form is a rewritten copy; listing issues compiles the original object.
    assert.equal(compiled.length, 1)
    assert.notEqual(compiled[0], schemas.SessionStageProposeArgs)
    assert.ok(validationIssues('SessionStageProposeArgs', {}).length > 0)
    assert.equal(compiled.length, 2)
    assert.equal(compiled[1], schemas.SessionStageProposeArgs)
  } finally {
    compile.mock.restore()
  }
})
