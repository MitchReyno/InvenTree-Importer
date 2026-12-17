import { assert } from '@invimport/test-kit/assert'
import { test, vi } from 'vitest'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { schemas, validate, validationIssues } from '../../../src/index.ts'
import { sharedValidationSchemas } from '../../../src/validation-schemas.ts'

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
  // A repeated fragment ajv rejects only fails the contract that uses it.
  const malformed = { type: 'string', maxLength: -1, description: 'm'.repeat(240) }
  registry.Malformed = { type: 'object', properties: { a: malformed, b: malformed } }
  registry.MalformedToo = { type: 'object', title: 'Too', properties: { c: malformed } }
  const leftOut = 'LeftOutWithOwnId' as keyof typeof schemas
  // A repeated schema carrying a huge plain annotation still validates through its shared form.
  const preview = {
    type: 'array',
    items: { type: 'integer' },
    description: 'p'.repeat(240),
    examples: [Array.from({ length: 150_000 }, (_, index) => index)],
  }
  registry.LargeExamplesA = { type: 'object', properties: { preview } }
  registry.LargeExamplesB = { type: 'object', title: 'B', properties: { preview } }

  // Its first use reports the original schema's error, as before; ajv keeps a schema whose
  // compile failed, so later uses of that contract behave as they always did.
  assert.throws(() => validate('Malformed' as keyof typeof schemas, {}), /schema is invalid/)
  validate('Health', { status: 'ok', api_version: 'bench-intake-app/1' })
  // Another contract sharing the rejected fragment still gets its own schema's error on first use.
  assert.throws(() => validate('MalformedToo' as keyof typeof schemas, {}), /schema is invalid/)
  assert.throws(() => validate('SessionEnvelope', {}), /invalid_contract/)

  validate('OtherDraftA' as keyof typeof schemas, { x: { note: 'y' } })
  validate('OtherDraftB' as keyof typeof schemas, { x: { note: 'y' } })
  assert.throws(
    () => validate('OtherDraftB' as keyof typeof schemas, { x: { note: 1 } }),
    /invalid_contract/,
  )
  // Register the generated id this contract also declares, so the two really would meet.
  const holder = Object.entries(sharedValidationSchemas(schemas).schemas).find(([, schema]) =>
    JSON.stringify(schema).includes('"urn:bench-intake:schema:1"'),
  )
  assert.ok(holder, 'some contract uses the first generated id')
  assert.throws(() => validate(holder[0] as keyof typeof schemas, {}), /invalid_contract/)
  const originalCompile = Ajv2020.prototype.compile
  let sharedCompiles = 0
  const compile = vi.spyOn(Ajv2020.prototype, 'compile').mockImplementation(function (
    this: Ajv2020,
    ...args: Parameters<Ajv2020['compile']>
  ) {
    const validator = originalCompile.apply(this, args)
    if (JSON.stringify(args[0]).includes('urn:bench-intake:schema:')) {
      sharedCompiles += 1
    }
    return validator
  })
  try {
    validate('LargeExamplesA' as keyof typeof schemas, { preview: [0] })
  } finally {
    compile.mockRestore()
  }
  assert.ok(sharedCompiles > 0, 'the large annotation did not stop its shared form')
  assert.deepEqual(validationIssues('LargeExamplesB' as keyof typeof schemas, { preview: [0] }), [])
  validate(leftOut, { code: 'x' })
  assert.throws(() => validate(leftOut, {}), /invalid_contract/)
  assert.deepEqual(validationIssues(leftOut, { code: 'x' }), [])
  assert.ok(validationIssues(leftOut, {}).length > 0)
  // Contracts that do use shared schemas, including the generated id it shares, still compile.
  assert.throws(() => validate('ProcessingInputV7', {}), /invalid_contract/)
  validate('Health', { status: 'ok', api_version: 'bench-intake-app/1' })
})
