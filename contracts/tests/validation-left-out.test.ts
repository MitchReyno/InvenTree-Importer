import { test } from 'node:test'
import assert from 'node:assert/strict'
import { schemas, validate, validationIssues } from '../src/index.ts'

// Its own file: the registry gains a contract before this process validates anything.
test('a contract left out of the rewrite validates apart, even with an id a shared schema takes', () => {
  const registry = schemas as unknown as Record<string, unknown>
  registry.LeftOutWithOwnId = {
    $id: 'urn:bench-intake:schema:1',
    type: 'object',
    required: ['code'],
    additionalProperties: false,
    properties: { code: { type: 'string', minLength: 1 } },
  }
  const leftOut = 'LeftOutWithOwnId' as keyof typeof schemas

  validate(leftOut, { code: 'x' })
  assert.throws(() => validate(leftOut, {}), /invalid_contract/)
  assert.deepEqual(validationIssues(leftOut, { code: 'x' }), [])
  assert.ok(validationIssues(leftOut, {}).length > 0)
  // Contracts that do use shared schemas, including the generated id it shares, still compile.
  assert.throws(() => validate('ProcessingInputV7', {}), /invalid_contract/)
  validate('Health', { status: 'ok', api_version: 'bench-intake-app/1' })
})
