import { assert } from '@invimport/test-kit/assert'
import { test, vi } from 'vitest'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { conforms, schemas, validationIssues } from '../../../src/index.ts'

// Its own file, so nothing has compiled `SessionStageProposeArgs` before.
test('conforms rejects with the shared validator alone; only listing issues compiles the inlined one', () => {
  const original = Ajv2020.prototype.compile
  const compiled: unknown[] = []
  const compile = vi.spyOn(Ajv2020.prototype, 'compile').mockImplementation(function (
    this: Ajv2020,
    ...args: Parameters<Ajv2020['compile']>
  ) {
    compiled.push(args[0])
    return original.apply(this, args)
  })
  try {
    assert.strictEqual(conforms('SessionStageProposeArgs', {}), false)
    assert.strictEqual(conforms('SessionStageProposeArgs', { nope: 1 }), false)
    // The shared form is a rewritten copy; listing issues compiles the original object.
    assert.strictEqual(compiled.length, 1)
    assert.notStrictEqual(compiled[0], schemas.SessionStageProposeArgs)
    assert.ok(validationIssues('SessionStageProposeArgs', {}).length > 0)
    assert.strictEqual(compiled.length, 2)
    assert.strictEqual(compiled[1], schemas.SessionStageProposeArgs)
  } finally {
    compile.mockRestore()
  }
})
