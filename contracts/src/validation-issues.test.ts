import { assert, test } from 'vitest'
import { contractAjv } from './index.ts'
import { copyValidationIssues, listableInFull } from './validation-issues.ts'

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
  return copyValidationIssues(tuple, validate.errors ?? [], value).map((issue) => issue.path)
}

test('a tuple slot’s fields are named by its own prefixItems schema', () => {
  assert.deepEqual(paths({ pair: ['a', {}] }), ['/pair/1/seal'])
  assert.deepEqual(paths({ pair: ['a', { seal: 1 }] }), ['/pair/1/seal'])
  // A field no slot schema owns stays unnamed.
  assert.deepEqual(paths({ pair: ['a', { seal: 'x', secret: 1 }] }), ['/pair/1'])
})

/** What a schema's refusal says, as the listing validator reports it. */
function told(schema: object, value: unknown, unavailable?: string[]) {
  const validate = contractAjv({ allErrors: true }).compile(schema)
  assert.strictEqual(validate(value), false, 'the schema refuses the value')
  return copyValidationIssues(schema, validate.errors ?? [], value, unavailable).map(
    (issue) => `${issue.path} ${issue.rule}: ${issue.reason}`,
  )
}

const shape = (properties: Record<string, object>, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
})
const text = { type: 'string' }
const fixed = (value: unknown) => ({ const: value, type: typeof value })

const source = {
  anyOf: [
    shape({ kind: fixed('note'), note_id: text }),
    shape({ kind: fixed('photo'), version_id: text, sha256: text }),
  ],
}

test('a union answers for the branch its discriminator selects', () => {
  assert.deepEqual(told(shape({ source }), { source: { kind: 'photo', version_id: 'v' } }), [
    '/source/sha256 required: This field is required.',
  ])
  assert.deepEqual(told({ type: 'array', items: source }, [{ kind: 'note', sha256: 'x' }]), [
    '/0/note_id required: This field is required.',
    '/0 additionalProperties: Unsupported field. Use only: kind, note_id.',
  ])
})

test('a missing or unknown discriminator is the one fault, with the values it takes', () => {
  assert.deepEqual(told(source, { version_id: 'v' }), [
    '/kind required: This field is required. Use one of: note, photo.',
  ])
  const unknown = told(source, { kind: 'sk-secret', version_id: 'v' })
  assert.deepEqual(unknown, ['/kind enum: Use one of: note, photo.'])
  assert.deepEqual(told(source, { kind: ['note'] }), unknown)
})

test('an unavailable choice is never offered, and selects no shape', () => {
  const others = '/kind enum: Use one of: note.'
  assert.deepEqual(told(source, { version_id: 'v' }, ['photo']), [
    '/kind required: This field is required. Use one of: note.',
  ])
  assert.deepEqual(told(source, { kind: 'link' }, ['photo']), [others])
  // The value is told what it may be, not how to complete a shape its sender cannot use.
  assert.deepEqual(told(source, { kind: 'photo', version_id: 'v' }, ['photo']), [others])
  // The other shapes answer as they do for a sender who can use every one.
  const note = { kind: 'note', sha256: 'x' }
  assert.deepEqual(told(source, note, ['photo']), told(source, note))
  assert.deepEqual(told(source, { kind: 'link' }, ['note', 'photo']), [
    '/kind enum: Use one of the allowed choices.',
  ])
  assert.deepEqual(told(shape({ url: text, pages: text }, []), { page: 1 }, ['url']), [
    ' additionalProperties: Unsupported field. Use only: pages.',
  ])
  const address = shape({ url: { type: 'string', pattern: '^https://' } }, [])
  for (const [url, fault] of [
    [3, 'type: Use a value of type: string.'],
    ['x', 'pattern: Use the required text format.'],
  ]) {
    assert.deepEqual(told(address, { url }), [`/url ${fault}`])
    const [rule] = String(fault).split(':')
    assert.deepEqual(told(address, { url }, ['url']), [`/url ${rule}: Leave this field out.`])
  }
})

test('a second discriminator separates branches the first one shares', () => {
  const frame = {
    anyOf: [
      shape({ type: fixed('ready') }),
      shape({ type: fixed('changed'), reset: fixed(true), reason: text }),
      shape({ type: fixed('changed'), reset: fixed(false), cursor: text }),
    ],
  }
  assert.deepEqual(told(frame, { type: 'changed', reset: false }), [
    '/cursor required: This field is required.',
  ])
  assert.deepEqual(told(frame, { type: 'changed', reset: 'no' }), [
    '/reset enum: Use one of: true, false.',
  ])
})

test('a discriminator can take several values, and be nested below a nullable union', () => {
  const mark = {
    anyOf: [
      { type: 'null' },
      {
        anyOf: [
          shape({ kind: { anyOf: [fixed('box'), fixed('ring')] }, width: text }),
          shape({ kind: fixed('arrow'), to: text }),
        ],
      },
    ],
  }
  assert.deepEqual(told(mark, { kind: 'ring' }), ['/width required: This field is required.'])
  assert.deepEqual(told(mark, { kind: 'dot' }), ['/kind enum: Use one of: box, ring, arrow.'])
  assert.deepEqual(told(mark, 3), [' type: Use a value of type: null, object.'])
})

test('shapes with nothing to tell them apart answer for the nearest one alone', () => {
  const fact = {
    anyOf: [
      shape({ value: text, basis: text, confidence: text }),
      shape({ determined: fixed(false), why: text }),
    ],
  }
  assert.deepEqual(told(fact, { value: 'v', basis: 'b' }), [
    '/confidence required: This field is required.',
  ])
  assert.deepEqual(told(fact, { determined: false }), ['/why required: This field is required.'])
  assert.deepEqual(told(fact, { why: 'torn' }), ['/determined required: This field is required.'])
})

test('a union of fixed values lists them, null included', () => {
  const level = { anyOf: [{ type: 'null' }, fixed('high'), fixed('low')] }
  assert.deepEqual(told(shape({ level }), { level: 'certain' }), [
    '/level enum: Use one of: null, high, low.',
  ])
  assert.deepEqual(told(shape({ level }), { level: 4 }), [
    '/level enum: Use one of: null, high, low.',
  ])
})

test('choices too long for a reason fall back to the general one', () => {
  const long = { anyOf: Array.from({ length: 20 }, (_, index) => fixed(`choice-number-${index}`)) }
  assert.deepEqual(told(shape({ long }), { long: 'x' }), [
    '/long enum: Use one of the allowed choices.',
  ])
})

test('a rule for at least one field names them instead of asking for the first', () => {
  const fields = { quantity: text, condition: text }
  const facts = {
    ...shape(fields, []),
    anyOf: Object.keys(fields).map((field) => ({
      required: [field],
      properties: { [field]: true },
    })),
  }
  assert.deepEqual(told(facts, {}), [' anyOf: Supply at least one of: quantity, condition.'])
  assert.deepEqual(told({ ...shape(fields, []), minProperties: 1 }, {}), [
    ' schema: Supply at least one of: quantity, condition.',
  ])
})

test('a field required beside another is named itself', () => {
  const amended = {
    ...shape({ mpn: text, mpn_evidence: text }, []),
    dependentRequired: { mpn: ['mpn_evidence'] },
  }
  assert.deepEqual(told(amended, { mpn: 'LM317T' }), [
    '/mpn_evidence required: This field is required.',
  ])
})

test('a fault repeated along a list leaves room for the others', () => {
  const schema = shape({ lines: { type: 'array', items: shape({ id: text }) }, name: text })
  // The list's twelve faults are all reported before the name's.
  const issues = told(schema, { lines: Array.from({ length: 12 }, () => ({})), name: 1 })
  assert.deepEqual(issues.slice(0, 3), [
    '/lines/0/id required: This field is required.',
    '/name type: Use a value of type: string.',
    '/lines/1/id required: This field is required.',
  ])
  assert.strictEqual(issues.length, 8)
})

test('a value is listed in full up to its size limit, however it is nested', () => {
  assert.strictEqual(listableInFull({ a: [1, 2, { b: null }] }), true)
  assert.strictEqual(listableInFull(Array.from({ length: 999 }, () => 0)), true)
  assert.strictEqual(listableInFull(Array.from({ length: 1000 }, () => 0)), false)
  assert.strictEqual(listableInFull(Array.from({ length: 500 }, () => [0])), false)
})

test('issues stop before their 2,048 bytes, and a path too long for one is not given', () => {
  const listed = (schema: object, value: unknown) => {
    const validate = contractAjv({ allErrors: true }).compile(schema)
    assert.strictEqual(validate(value), false, 'the schema refuses the value')
    return copyValidationIssues(schema, validate.errors ?? [], value)
  }
  const names = Array.from({ length: 8 }, (_, index) => `${'field'.repeat(40)}${index}`)
  const issues = listed(
    shape(Object.fromEntries(names.map((name) => [name, { enum: ['a'.repeat(130), 'b'] }]))),
    Object.fromEntries(names.map((name) => [name, 'c'])),
  )
  const size = (list: unknown[]) => Buffer.byteLength(JSON.stringify(list))
  assert.ok(issues.length > 0 && issues.length < names.length)
  assert.ok(size(issues) <= 2048)
  // Each fault here is the same size, so any of them stands for the next.
  assert.ok(size([...issues, issues[0]]) > 2048, 'one more would not have fitted')

  const long = 'field'.repeat(60)
  const [issue] = listed(shape({ [long]: text }), { [long]: 1 })
  assert.strictEqual(issue.path, '/[field]')
})

test('a shape that allows a discriminator’s value beside another shape stays open with it', () => {
  const either = shape({ kind: { enum: ['note', 'photo'] }, page: text })
  const photo = shape({ kind: fixed('photo'), page: text, sha256: text })
  assert.deepEqual(
    told(shape({ source: { anyOf: [either, photo] } }), { source: { kind: 'photo' } }),
    ['/source/page required: This field is required.'],
  )
})

test('a key the schema does not name is never repeated', () => {
  const lots = { type: 'object', additionalProperties: shape({ id: text }) }
  assert.deepEqual(told(shape({ lots }), { lots: { 'sk-secret': {} } }), [
    '/lots/[field]/[field] required: This field is required.',
  ])
})

test('a field name a schema path escapes still leads to its own shape', () => {
  assert.deepEqual(told(shape({ 'part no/%': source }), { 'part no/%': { kind: 'note' } }), [
    '/part no~1%/note_id required: This field is required.',
  ])
})

test('a field two rules ask for is listed once', () => {
  const schema = { ...shape({ a: text, b: text }), dependentRequired: { a: ['b'] } }
  assert.deepEqual(told(schema, { a: 'x' }), ['/b required: This field is required.'])
})
