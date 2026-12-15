import assert from 'node:assert/strict'
import { mock, test } from 'node:test'

import { Ajv2020 } from 'ajv/dist/2020.js'

import { validationIssues } from '../../../src/index.ts'

// Its own file, so nothing has compiled `Health` before.
test('a contract that reaches no shared schema compiles once, even to report issues', () => {
  const original = Ajv2020.prototype.compile
  let compiles = 0
  const compile = mock.method(
    Ajv2020.prototype,
    'compile',
    function (this: Ajv2020, ...args: Parameters<Ajv2020['compile']>) {
      compiles += 1
      return original.apply(this, args)
    },
  )
  try {
    assert.ok(validationIssues('Health', {}).length > 0)
  } finally {
    compile.mock.restore()
  }
  assert.equal(compiles, 1)
})
