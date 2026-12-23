import { assert, test } from 'vitest'
import { contractAjv } from './index.ts'
import { copyValidationIssues } from './validation-issues.ts'

const tuple = {
  type: 'object',
  properties: {
    pair: {
      type: 'array',
      prefixItems: [
        { type: 'string' },
        {
          type: 'object',
          properties: { seal: { type: 'string' } },
          required: ['seal'],
          additionalProperties: false,
        },
      ],
      items: false,
      minItems: 2,
      maxItems: 2,
    },
  },
}

const paths = (value: unknown) => {
  const validate = contractAjv().compile(tuple)
  assert.strictEqual(validate(value), false)
  return copyValidationIssues(tuple, validate.errors ?? []).map((issue) => issue.path)
}

test('a tuple slot’s fields are named by its own prefixItems schema', () => {
  assert.deepEqual(paths({ pair: ['a', {}] }), ['/pair/1/seal'])
  assert.deepEqual(paths({ pair: ['a', { seal: 1 }] }), ['/pair/1/seal'])
  // A field no slot schema owns stays unnamed.
  assert.deepEqual(paths({ pair: ['a', { seal: 'x', secret: 1 }] }), ['/pair/1'])
})
