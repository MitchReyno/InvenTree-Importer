import { assert, test, vi } from 'vitest'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { validationIssues } from './index.ts'

// Its own file, so nothing has compiled `Health` before.
test('a contract that reaches no shared schema compiles once to check and once to list issues', () => {
  const original = Ajv2020.prototype.compile
  let compiles = 0
  const compile = vi.spyOn(Ajv2020.prototype, 'compile').mockImplementation(function (
    this: Ajv2020,
    ...args: Parameters<Ajv2020['compile']>
  ) {
    compiles += 1
    return original.apply(this, args)
  })
  try {
    assert.ok(validationIssues('Health', {}).length > 0)
    assert.strictEqual(compiles, 2)
    assert.ok(validationIssues('Health', { status: 1 }).length > 0)
  } finally {
    compile.mockRestore()
  }
  assert.strictEqual(compiles, 2, 'a later refusal compiles nothing')
})
