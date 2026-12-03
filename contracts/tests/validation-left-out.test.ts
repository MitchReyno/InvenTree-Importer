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
  // A repeated fragment declaring another draft would need its metaschema if registered alone.
  const otherDraft = {
    $schema: 'https://json-schema.org/draft/2019-09/schema',
    type: 'object',
    properties: { note: { type: 'string', description: 'n'.repeat(240) } },
  }
  registry.OtherDraftA = { type: 'object', properties: { x: otherDraft } }
  registry.OtherDraftB = { type: 'object', title: 'B', properties: { x: otherDraft } }
  const leftOut = 'LeftOutWithOwnId' as keyof typeof schemas

  validate('OtherDraftA' as keyof typeof schemas, { x: { note: 'y' } })
  validate('OtherDraftB' as keyof typeof schemas, { x: { note: 'y' } })
  assert.throws(
    () => validate('OtherDraftB' as keyof typeof schemas, { x: { note: 1 } }),
    /invalid_contract/,
  )
  validate(leftOut, { code: 'x' })
  assert.throws(() => validate(leftOut, {}), /invalid_contract/)
  assert.deepEqual(validationIssues(leftOut, { code: 'x' }), [])
  assert.ok(validationIssues(leftOut, {}).length > 0)
  // Contracts that do use shared schemas, including the generated id it shares, still compile.
  assert.throws(() => validate('ProcessingInputV7', {}), /invalid_contract/)
  validate('Health', { status: 'ok', api_version: 'bench-intake-app/1' })
})
