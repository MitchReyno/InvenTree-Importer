import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js'
import { Type } from '@sinclair/typebox'
import { LIVE_PROTOCOL, schemas, validate, validationIssues } from '../src/index.ts'
import { validInt64 } from '../src/scalars.ts'
import { copyValidationIssues } from '../src/validation-issues.ts'
import { sharedValidationSchemas } from '../src/validation-schemas.ts'

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type SchemaNode = Record<string, unknown>

function ajv() {
  const instance = new Ajv2020({
    strict: true,
    allErrors: false,
    coerceTypes: false,
    useDefaults: false,
    removeAdditional: false,
  })
  instance.addFormat('int64', validInt64)
  return instance
}

/** A shared sub-schema large enough to deduplicate, built independently of the contracts. */
function largeObject(field: string): SchemaNode {
  return {
    type: 'object',
    required: [field],
    additionalProperties: false,
    properties: {
      [field]: { type: 'string', pattern: '^[a-z]{1,64}$', minLength: 1, maxLength: 64 },
      [`${field}_note`]: { type: 'string', maxLength: 4096, description: 'x'.repeat(120) },
    },
  }
}

test('repeated sub-schemas become references to one shared schema', () => {
  const shared = largeObject('label')
  const rewritten = sharedValidationSchemas({
    First: { type: 'object', properties: { a: shared } },
    Second: { type: 'array', items: shared },
  })

  assert.equal(rewritten.shared.length, 1)
  const id = rewritten.shared[0].$id
  assert.equal(id, 'urn:bench-intake:schema:1')
  assert.deepEqual(rewritten.schemas.First, { type: 'object', properties: { a: { $ref: id } } })
  assert.deepEqual(rewritten.schemas.Second, { type: 'array', items: { $ref: id } })
})

test('data keywords, small sub-schemas and fragments needing a parent type stay inline', () => {
  // Data shaped like a shareable schema, so reading `const` or `enum` as a schema would share it.
  const data = { type: 'string', description: 'v'.repeat(240) }
  const small = { type: 'string', maxLength: 8 }
  // Valid only beside its parent's type: strict types reject `minLength` at an untyped root.
  const typeDependent = { minLength: 2, description: 'd'.repeat(240) }
  const untypedWrapper = { anyOf: [{ minLength: 2 }, { const: 'a' }], description: 'w'.repeat(240) }
  const input = {
    A: { const: data, enum: [data], required: ['x'], properties: { x: small } },
    B: { const: data, enum: [data], required: ['x'], properties: { x: small } },
    C: { type: 'string', allOf: [typeDependent], anyOf: [untypedWrapper] },
    D: { type: 'string', allOf: [typeDependent], anyOf: [untypedWrapper] },
  }

  const rewritten = sharedValidationSchemas(input)

  assert.deepEqual(rewritten.shared, [])
  assert.deepEqual(rewritten.schemas, input)
})

test('a contract using a resource-relative keyword is left out and shares nothing', () => {
  const fragment = { ...largeObject('code'), properties: { code: { $ref: '#/$defs/value' } } }
  const input = {
    A: { $defs: { value: { type: 'string' } }, type: 'object', properties: { f: fragment } },
    B: { $defs: { value: { type: 'number' } }, type: 'object', properties: { f: fragment } },
  }

  const rewritten = sharedValidationSchemas(input)

  assert.deepEqual(rewritten.shared, [])
  assert.deepEqual(rewritten.schemas, {})
})

test('rewritten schemas still compile under strict mode where a fragment relies on its context', () => {
  // An `allOf` member may require a property that a sibling member defines, and an untyped
  // fragment may rely on its parent's type. Only these fragments repeat; their parents differ.
  const requiresSibling = {
    type: 'object',
    required: ['code'],
    description: 'r'.repeat(240),
    properties: { note: { type: 'string', maxLength: 4096 } },
  }
  const untyped = { anyOf: [{ minLength: 2 }, { const: 'a' }], description: 'w'.repeat(240) }
  const parents: Record<string, SchemaNode> = {
    A: {
      type: 'object',
      allOf: [{ type: 'object', properties: { code: { type: 'string' } } }, requiresSibling],
    },
    B: {
      type: 'object',
      title: 'B',
      allOf: [
        { type: 'object', properties: { code: { type: 'string', maxLength: 9 } } },
        requiresSibling,
      ],
    },
    C: { type: 'string', anyOf: [untyped] },
    D: { type: 'string', title: 'D', anyOf: [untyped] },
  }
  const rewritten = sharedValidationSchemas(parents)
  const strict = ajv()
  for (const schema of rewritten.shared) {
    strict.addSchema(schema)
  }

  for (const [name, parent] of Object.entries(parents)) {
    const validator = strict.compile(rewritten.schemas[name] as SchemaNode)
    const inline = ajv().compile(parent)
    for (const value of [{ code: 'x' }, {}, { code: 1 }, 'x', 'xyz', 'a']) {
      assert.equal(validator(value), inline(value), `${name} for ${JSON.stringify(value)}`)
    }
  }
})

test('contracts with their own ids or values JSON cannot hold are left out', () => {
  const shared = largeObject('label')
  const rewritten = sharedValidationSchemas({
    OwnId: { $id: 'urn:bench-intake:schema:1', type: 'object', properties: { a: shared } },
    Unserialisable: { type: 'string', default: 1n },
    First: { type: 'object', properties: { a: shared } },
    Second: { type: 'array', items: shared },
  })

  assert.deepEqual(Object.keys(rewritten.schemas).sort(), ['First', 'Second'])
  assert.equal(rewritten.shared.length, 1)
})

/** Compiles each schema inlined and rewritten in strict ajv and compares their results. */
function assertSameValidation(input: Record<string, unknown>, values: unknown[]) {
  const rewritten = sharedValidationSchemas(input)
  const strict = ajv()
  for (const schema of rewritten.shared) {
    strict.addSchema(schema)
  }
  for (const [name, schema] of Object.entries(input)) {
    const inline = ajv().compile(schema as SchemaNode)
    const fromShared = Object.hasOwn(rewritten.schemas, name)
      ? strict.compile(rewritten.schemas[name] as SchemaNode)
      : inline
    for (const value of values) {
      assert.equal(fromShared(value), inline(value), `${name} for ${JSON.stringify(value)}`)
    }
  }
  return rewritten
}

test('a union branch defining a property its parent requires stays inline', () => {
  const branch = {
    type: 'object',
    properties: { code: { type: 'string', description: 'c'.repeat(240) } },
  }
  assertSameValidation(
    {
      A: { type: 'object', required: ['code'], anyOf: [branch, { type: 'object' }] },
      B: { type: 'object', required: ['code'], title: 'B', anyOf: [branch, { type: 'object' }] },
    },
    [{ code: 'x' }, {}, { code: 1 }],
  )
})

test('a contract whose data is not plain JSON is left out', () => {
  const rewritten = assertSameValidation(
    {
      Empty: { type: 'object', description: 'e'.repeat(240), const: {} },
      Undefined: { type: 'object', description: 'e'.repeat(240), const: { note: undefined } },
    },
    [{}, { note: 'x' }],
  )
  assert.deepEqual(Object.keys(rewritten.schemas), ['Empty'])
})

test('items under uniqueItems stay inline, so uniqueness compares the same way', () => {
  const item = { type: 'string', description: 'u'.repeat(240) }
  const rewritten = assertSameValidation(
    {
      A: { type: 'array', uniqueItems: true, items: item },
      B: { type: 'array', uniqueItems: true, items: item, title: 'B' },
    },
    [
      ['__proto__', '__proto__'],
      ['a', 'b'],
      ['a', 'a'],
    ],
  )
  assert.deepEqual(rewritten.shared, [])
})

test('a union branch defining what a sibling member requires stays inline', () => {
  const code = Type.Object({ code: Type.String({ description: 'c'.repeat(240) }) })
  const legacyCode = Type.Object({ code: Type.String(), legacy: Type.Boolean() })
  const requiresCode = { type: 'object', required: ['code'] }
  const rewritten = assertSameValidation(
    {
      A: Type.Intersect([Type.Union([code, legacyCode]), requiresCode as never], {
        type: 'object',
      }),
      B: Type.Intersect([Type.Union([code, legacyCode]), requiresCode as never], {
        type: 'object',
        title: 'B',
      }),
    },
    [{ code: 'x' }, {}, { code: 1 }, { code: 'x', legacy: true }],
  )
  // The branches stay inline; only property schemas inside them, which describe other values, are shared.
  const union = ((rewritten.schemas.A as SchemaNode).allOf as SchemaNode[])[0]
  for (const branch of union.anyOf as SchemaNode[]) {
    assert.equal(branch.$ref, undefined)
  }
})

test('a dependentSchemas branch that needs its parent properties stays inline', () => {
  const dependency = {
    type: 'object',
    allOf: [{ required: ['endpoint'] }],
    properties: { note: { type: 'string', description: 'n'.repeat(240) } },
  }
  const parent = (title: string) => ({
    type: 'object',
    title,
    properties: { provider: { type: 'string' }, endpoint: { type: 'string' } },
    dependentSchemas: { provider: dependency },
  })
  assertSameValidation({ A: parent('A'), B: parent('B') }, [
    { provider: 'p', endpoint: 'e' },
    { provider: 'p' },
    {},
  ])
})

test('arrays holding more than their indices and cyclic data leave a contract out, and the rest still validate', () => {
  const tuple = (value: unknown) => ({
    type: 'object',
    description: 's'.repeat(240),
    properties: { x: { type: 'array', const: value } },
  })
  // An example that refers back to its parent is an in-memory TypeBox value JSON cannot hold.
  const cyclic: Record<string, unknown> = { type: 'string', description: 'c'.repeat(240) }
  cyclic.examples = [cyclic]
  // A hole padded out by another key, and an array with its own `map`, hold more than indices.
  const padded = Object.assign(Array(1), { extra: 0 })
  const ownMap = Object.assign([null], { map: 0 })
  const rewritten = assertSameValidation(
    {
      Sparse: tuple(Array(1)),
      Padded: tuple(padded),
      OwnMap: tuple(ownMap),
      Dense: tuple([null]),
      Cyclic: cyclic,
      Plain: tuple([null]),
    },
    [{ x: [null] }, { x: [] }, 'x'],
  )
  assert.deepEqual(Object.keys(rewritten.schemas).sort(), ['Dense', 'Plain'])
})

test('an inherited toJSON hook is honoured, as JSON.stringify honours it', () => {
  // Under the hook every array serialises as 'same', so the two fragments read as one.
  const repeated = (example: unknown) => {
    const fragment = { type: 'object', description: 'h'.repeat(240), examples: [example] }
    return { type: 'object', properties: { a: fragment, b: fragment } }
  }
  const input = { One: repeated([1]), Two: repeated([2]) }
  Object.defineProperty(Array.prototype, 'toJSON', { value: () => 'same', configurable: true })
  try {
    assert.equal(sharedValidationSchemas(input).shared.length, 1)
  } finally {
    delete (Array.prototype as { toJSON?: unknown }).toJSON
  }
  assert.equal(sharedValidationSchemas(input).shared.length, 2)
})

test('an inherited toJSON hook that changes a fragment is seen by every later contract', () => {
  // Serialising the first contract gives the shared fragment a hidden `undefined`, which leaves
  // the second contract out, as a fresh walk without any cache finds.
  const fragment: Record<string, unknown> = { type: 'object', description: 'm'.repeat(240) }
  const contract = () => ({ type: 'object', properties: { a: fragment, b: fragment } })
  function toJSON(this: unknown) {
    if (this === fragment) {
      fragment.hidden = undefined
    }
    return this
  }
  Object.defineProperty(Object.prototype, 'toJSON', { value: toJSON, configurable: true })
  try {
    assert.deepEqual(
      Object.keys(sharedValidationSchemas({ One: contract(), Two: contract() }).schemas),
      ['One'],
    )
  } finally {
    delete (Object.prototype as { toJSON?: unknown }).toJSON
  }
})

test('a symbol getter leaves its contract out, while symbol data is ignored', () => {
  const repeated = () => {
    const fragment = { type: 'string', description: 'y'.repeat(240) }
    return { type: 'object', properties: { a: fragment, b: fragment } }
  }
  // Copying a schema runs a getter, which could change it after its form was cached.
  const withGetter = Object.defineProperty(repeated(), Symbol('hook'), {
    get: () => 0,
    enumerable: true,
  })
  const withMetadata = Object.assign(repeated(), { [Symbol('kind')]: 'Object' })

  const rewritten = sharedValidationSchemas({ Getter: withGetter, Metadata: withMetadata })

  assert.deepEqual(Object.keys(rewritten.schemas), ['Metadata'])
})

test('a boxed primitive leaves its contract out, since JSON writes it as the primitive', () => {
  // No own keys and an ordinary prototype, yet `JSON.stringify` writes `false`, not `{}`.
  const boxed: unknown = Object.setPrototypeOf(new Boolean(false), Object.prototype)
  const repeated = (example: unknown) => {
    const fragment = { type: 'object', description: 'b'.repeat(240), examples: [example] }
    return { type: 'object', properties: { a: fragment, b: fragment } }
  }

  const rewritten = sharedValidationSchemas({ Boxed: repeated(boxed), Empty: repeated({}) })

  assert.deepEqual(Object.keys(rewritten.schemas), ['Empty'])
})

test('a propertyNames schema stays inline, where strict mode checks it as a string', () => {
  const names = { type: 'string', pattern: '^[a-z]+$', description: 'p'.repeat(240) }
  const input = {
    A: { type: 'object', propertyNames: names },
    B: { type: 'object', title: 'B', propertyNames: names },
  }

  const rewritten = sharedValidationSchemas(input)

  assert.deepEqual(rewritten.shared, [])
  assert.deepEqual(rewritten.schemas, input)
})

test('the corpus reaches every branch of a union inside a record value', () => {
  const record = Type.Record(
    Type.String(),
    Type.Union(['a', 'b', 'c', 'd'].map((value) => Type.Literal(value))),
  )
  const values = [...corpus(record, null)]
  assert.ok(values.some((value) => isRecord(value) && Object.values(value).includes('d')))
})

test('custom serialisation or a throwing getter leaves a contract out, and the rest still validate', () => {
  const fragment = (status: unknown) => ({
    type: 'object',
    description: 'f'.repeat(240),
    properties: { status: { type: 'string' } },
    const: status,
  })
  const disguised = Object.defineProperty({ status: 'draft' }, 'toJSON', {
    value: () => ({ status: 'ready' }),
    enumerable: false,
  })
  const lazy = Object.defineProperty({}, 'example', {
    get() {
      throw new Error('lazy_example')
    },
    enumerable: true,
  })
  const rewritten = assertSameValidation(
    {
      Disguised: fragment(disguised),
      Literal: fragment({ status: 'ready' }),
      Other: fragment({ status: 'ready' }),
      Lazy: { type: 'string', examples: [lazy] },
    },
    [{ status: 'draft' }, { status: 'ready' }, 'x'],
  )
  assert.deepEqual(Object.keys(rewritten.schemas).sort(), ['Literal', 'Other'])
})

test('a shared schema under additionalProperties validates extra values the same way', () => {
  const extra = { type: 'boolean', description: 'e'.repeat(240) }
  const object = (title: string) => ({
    type: 'object',
    title,
    properties: { label: { type: 'string' } },
    additionalProperties: extra,
  })
  const rewritten = assertSameValidation({ A: object('A'), B: object('B') }, [
    { label: 'x', enabled: true },
    { label: 'x', enabled: 1 },
    { label: 'x' },
  ])
  assert.equal(rewritten.shared.length, 1)
})

test('fragments with object or array constants stay inline, with their parents', () => {
  const fragment = () => ({
    type: 'object',
    description: 'k'.repeat(240),
    const: { toString: 'render' },
  })
  const parent = (title: string) => ({
    type: 'object',
    title,
    properties: { a: fragment(), b: { type: 'array', items: fragment() } },
  })
  const input = { A: parent('A'), B: parent('B') }
  const rewritten = sharedValidationSchemas(input)
  assert.deepEqual(rewritten.shared, [])
  // Each original keeps its own constant, which a value can match by identity.
  const own = (input.B.properties.a as { const: unknown }).const
  assert.equal(ajv().compile(rewritten.schemas.B as SchemaNode)({ a: own }), true)
})

test('the corpus reaches every branch of a union in extra properties', () => {
  const schema = {
    type: 'object',
    properties: { label: { type: 'string' } },
    additionalProperties: { anyOf: ['a', 'b', 'c', 'd'].map((value) => ({ const: value })) },
  }
  const values = [...corpus(schema, null)]
  assert.ok(values.some((value) => isRecord(value) && value.extra_field === 'd'))
})

test('a contract using the legacy dependencies keyword is left out', () => {
  const fragment = { type: 'object', description: 'd'.repeat(240) }
  const rewritten = sharedValidationSchemas({
    A: { type: 'object', properties: { x: fragment }, dependencies: { code: { required: ['x'] } } },
    B: { type: 'object', properties: { x: fragment } },
    C: { type: 'object', title: 'C', properties: { x: fragment } },
  })
  assert.deepEqual(Object.keys(rewritten.schemas).sort(), ['B', 'C'])
})

test('the corpus reaches every branch of a union under contains', () => {
  const kinds = ['cold', 'warm', 'hot', 'frozen']
  const schema = {
    type: 'array',
    items: {
      type: 'object',
      required: ['kind', 'payload'],
      properties: { kind: { type: 'string' }, payload: { type: 'string' } },
    },
    contains: {
      anyOf: kinds.map((kind) => ({
        type: 'object',
        required: ['kind'],
        properties: { kind: { type: 'string', const: kind } },
      })),
    },
  }
  const inline = ajv().compile(schema)
  const accepted = [...corpus(schema, null)].filter((value) => inline(value))
  // Each branch has an accepted array whose only matching element is that branch's.
  for (const kind of kinds) {
    assert.ok(
      accepted.some(
        (value) =>
          Array.isArray(value) &&
          value.some((item) => isRecord(item) && item.kind === kind) &&
          value.every(
            (item) => !isRecord(item) || item.kind === kind || !kinds.includes(String(item.kind)),
          ),
      ),
      kind,
    )
  }
})

test('validate refuses a bad digest in a retained datasheet', () => {
  const inline = ajv().compile(schemas.ResearchV1)
  const valid = [...corpus(schemas.ResearchV1, null)].find(
    (value) =>
      inline(value) &&
      isRecord(value) &&
      isRecord(value.datasheet) &&
      isRecord(value.datasheet.version),
  )
  assert.ok(valid, 'no accepted ResearchV1 with a retained datasheet')
  assert.equal(rejects('ResearchV1', valid), false)
  const badDigest = edit(valid, ['datasheet', 'version', 'sha256'], () => 'not-a-digest')
  assert.equal(rejects('ResearchV1', badDigest), true)
})

test('expanding the shared references gives back every original contract', () => {
  const rewritten = sharedValidationSchemas(schemas)
  const shared = new Map(rewritten.shared.map((schema) => [schema.$id as string, schema]))
  const expand = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      return node.map(expand)
    }
    if (!isSchemaObjectNode(node)) {
      return node
    }
    const reference = node.$ref
    if (typeof reference === 'string' && shared.has(reference)) {
      assert.deepEqual(Object.keys(node), ['$ref'])
      const { $id: _id, ...schema } = shared.get(reference) as SchemaNode
      return expand(schema)
    }
    return Object.fromEntries(Object.entries(node).map(([key, value]) => [key, expand(value)]))
  }
  assert.ok(Object.keys(rewritten.schemas).length > 290)
  for (const [name, schema] of Object.entries(rewritten.schemas)) {
    // As JSON, which ajv reads; TypeBox's symbol keys are not part of the schema.
    const original = JSON.parse(JSON.stringify(schemas[name as keyof typeof schemas]))
    assert.deepEqual(expand(schema), original, name)
  }
})

test('a property named $schema does not leave a contract out, a declaration does', () => {
  const fragment = { type: 'object', description: 's'.repeat(240) }
  const rewritten = sharedValidationSchemas({
    A: { type: 'object', properties: { x: fragment, $schema: { type: 'string' } } },
    B: { type: 'object', properties: { x: fragment } },
    C: {
      type: 'object',
      properties: { x: fragment, y: { $schema: 'http://json-schema.org/draft-07/schema#' } },
    },
  })
  assert.deepEqual(Object.keys(rewritten.schemas).sort(), ['A', 'B'])
  assert.equal(rewritten.shared.length, 1)
})

test('a contract using $recursiveAnchor is left out', () => {
  const fragment = { type: 'string', description: 'r'.repeat(240), $recursiveAnchor: true }
  const rewritten = sharedValidationSchemas({
    A: { type: 'object', properties: { x: fragment, y: fragment } },
  })
  assert.deepEqual(Object.keys(rewritten.schemas), [])
})

test('a property named dependencies does not leave a contract out', () => {
  const fragment = { type: 'object', description: 'd'.repeat(240) }
  const rewritten = sharedValidationSchemas({
    A: { type: 'object', properties: { x: fragment, dependencies: { type: 'array' } } },
    B: { type: 'object', properties: { x: fragment } },
  })
  assert.deepEqual(Object.keys(rewritten.schemas).sort(), ['A', 'B'])
  assert.equal(rewritten.shared.length, 1)
})

test('the corpus accepts a value for every branch of a tuple slot', () => {
  const notes = ['abc', 'def', 'ghi', 'jkl', 'mno', 'pqr', 'stu', 'vwx']
  const schema = {
    type: 'object',
    properties: {
      tuple: {
        type: 'array',
        prefixItems: [
          {
            anyOf: notes.map((note) => ({
              type: 'object',
              required: ['note'],
              properties: { note: { type: 'string', const: note } },
            })),
          },
        ],
        items: false,
        minItems: 1,
      },
    },
  }
  const inline = ajv().compile(schema)
  const accepted = [...corpus(schema, null)].filter((value) => inline(value))
  for (const note of notes) {
    assert.ok(
      accepted.some(
        (value) =>
          isRecord(value) &&
          Array.isArray(value.tuple) &&
          isRecord(value.tuple[0]) &&
          value.tuple[0].note === note,
      ),
      note,
    )
  }
})

test('the corpus accepts a tuple whose slot also matches contains', () => {
  const codes = ['ab', 'cd', 'ef', 'gh', 'ij', 'kl', 'mn', 'op']
  const schema = {
    type: 'array',
    prefixItems: [
      {
        type: 'object',
        required: ['label'],
        properties: { label: { type: 'string' }, code: { type: 'string' } },
      },
    ],
    items: false,
    minItems: 1,
    contains: {
      anyOf: codes.map((code) => ({
        type: 'object',
        required: ['code'],
        properties: { code: { type: 'string', const: code } },
      })),
    },
  }
  const inline = ajv().compile(schema)
  const accepted = [...corpus(schema, null)].filter((value) => inline(value))
  for (const code of codes) {
    assert.ok(
      accepted.some(
        (value) => Array.isArray(value) && isRecord(value[0]) && value[0].code === code,
      ),
      code,
    )
  }
  // Boolean schemas sample without throwing.
  assert.ok([...corpus({ type: 'array', items: true, contains: true }, null)].length > 0)
})

test('the corpus accepts each branch of a union inside an intersection', () => {
  const states = ['queued', 'running', 'paused', 'failed', 'done', 'archived']
  const schema = {
    type: 'object',
    properties: {
      job: {
        allOf: [
          {
            type: 'object',
            required: ['state'],
            properties: { state: { anyOf: states.map((state) => ({ const: state })) } },
          },
          { type: 'object', required: ['label'], properties: { label: { type: 'string' } } },
        ],
      },
    },
  }
  const inline = ajv().compile(schema)
  const accepted = [...corpus(schema, null)].filter((value) => inline(value))
  for (const state of states) {
    assert.ok(
      accepted.some((value) => isRecord(value) && isRecord(value.job) && value.job.state === state),
      state,
    )
  }
})

test('every string pattern in the registry has a sample string', () => {
  const patterns = new Set<string>()
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk)
    } else if (isSchemaObjectNode(node)) {
      if (typeof node.pattern === 'string') {
        patterns.add(node.pattern)
      }
      Object.values(node).forEach(walk)
    }
  }
  walk(schemas)
  // A pattern no string matches is sampled as 'x', so every value containing it is rejected.
  assert.deepEqual(
    [...patterns].filter((pattern) => {
      const matches = new RegExp(pattern, 'u')
      return !STRING_CANDIDATES.some((candidate) => matches.test(candidate))
    }),
    [],
  )
})

test('every record pattern in the registry has a sample key', () => {
  const patterns = new Set<string>()
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk)
    } else if (isSchemaObjectNode(node)) {
      if (isSchemaObjectNode(node.patternProperties)) {
        Object.keys(node.patternProperties).forEach((pattern) => patterns.add(pattern))
      }
      Object.values(node).forEach(walk)
    }
  }
  walk(schemas)
  // A record no key can fill would be sampled empty, leaving its values untested.
  assert.deepEqual(
    [...patterns].filter((pattern) => recordKey(pattern) === undefined),
    [],
  )
})

test('the corpus keeps both members of an intersection that share a field', () => {
  const states = ['queued', 'running', 'paused', 'failed', 'done', 'archived']
  const schema = {
    type: 'object',
    properties: {
      job: {
        allOf: [
          {
            type: 'object',
            required: ['details'],
            properties: {
              details: {
                type: 'object',
                required: ['state'],
                properties: { state: { anyOf: states.map((state) => ({ const: state })) } },
              },
            },
          },
          {
            type: 'object',
            required: ['details'],
            properties: {
              details: {
                type: 'object',
                required: ['label'],
                properties: { label: { type: 'string' } },
              },
            },
          },
        ],
      },
    },
  }
  const inline = ajv().compile(schema)
  const accepted = [...corpus(schema, null)].filter((value) => inline(value))
  for (const state of states) {
    assert.ok(
      accepted.some(
        (value) =>
          isRecord(value) &&
          isRecord(value.job) &&
          isRecord(value.job.details) &&
          value.job.details.state === state,
      ),
      state,
    )
  }
})

test('a shared schema references the shared schemas nested in it', () => {
  const inner = largeObject('code')
  const outer = { type: 'object', properties: { inner, extra: { type: 'array', items: inner } } }
  const rewritten = sharedValidationSchemas({
    A: { type: 'object', properties: { x: outer } },
    B: { type: 'array', items: outer },
  })

  const outerShared = rewritten.shared.find((schema) =>
    Object.hasOwn(schema.properties as SchemaNode, 'inner'),
  )
  const innerShared = rewritten.shared.find((schema) => schema !== outerShared)
  assert.ok(innerShared && outerShared)
  assert.deepEqual((outerShared.properties as SchemaNode).inner, { $ref: innerShared.$id })
})

const STRING_CANDIDATES = [
  '10000000-0000-4000-8000-000000000001',
  'a'.repeat(64),
  'a'.repeat(32),
  '1',
  '0',
  '2026-12-03T10:00:00.000Z',
  '2026-12-03T10:00:00Z',
  'image/png',
  'https://example.com/datasheet',
  // A National Stock Number.
  '5962-01-123-4567',
  // An in-app attention route under a batch.
  '10000000-0000-4000-8000-000000000001/processing',
  'x',
  // Last, so they do not change the string chosen for any pattern an earlier one matches.
  '2026-01-15',
  'AUD',
  '1.2.3',
  'outbox:10000000-0000-4000-8000-000000000001:1',
  'sk-ant-oat01-sample-token',
]
// The strings above that only fill patterns, and are not worth trying at every string leaf.
const SAMPLE_ONLY_FROM = STRING_CANDIDATES.indexOf('2026-01-15')
// Boundary strings that match common patterns but break formats or ranges.
const MUTATED_STRINGS = ['9223372036854775808', '9223372036854775807', '-1', '', 'X'.repeat(300)]

/**
 * Picks a union's branch, given the union's position in the schema and its branch count. Seed
 * choices take branch `seed` everywhere; path choices aim at one branch of one union.
 */
type Choose = (union: string, branches: number) => number

function isSchemaObjectNode(value: unknown): value is SchemaNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function bySeed(seed: number): Choose {
  return (_, branches) => seed % branches
}

/** Chooses `branch` at `target`, the branch leading to `target` above it, and the first elsewhere. */
function towards(target: string, branch: number): Choose {
  return (union) => {
    if (union === target) {
      return branch
    }
    if (target.startsWith(`${union}/`)) {
      return Number(target.slice(union.length + 1).split('/')[0])
    }
    return 0
  }
}

/** Every union's position in the schema, as `sample` names them, with its branch count. */
function unions(schema: unknown, at = '#', found: [string, number][] = []): [string, number][] {
  if (typeof schema === 'boolean') {
    return found
  }
  const node = (schema ?? {}) as SchemaNode
  if ('const' in node || Array.isArray(node.enum)) {
    return found
  }
  const variants = (node.anyOf ?? node.oneOf) as unknown[] | undefined
  if (Array.isArray(variants) && variants.length) {
    found.push([at, variants.length])
    variants.forEach((variant, index) => unions(variant, `${at}/${index}`, found))
    return found
  }
  for (const [key, child] of Object.entries((node.properties ?? {}) as SchemaNode)) {
    unions(child, `${at}/p:${key}`, found)
  }
  if (node.items) {
    unions(node.items, `${at}/items`, found)
  }
  if (node.contains) {
    unions(node.contains, `${at}/contains`, found)
  }
  if (Array.isArray(node.prefixItems)) {
    node.prefixItems.forEach((slot, index) => unions(slot, `${at}/prefixItems/${index}`, found))
  }
  if (Array.isArray(node.allOf)) {
    node.allOf.forEach((member, index) => unions(member, `${at}/allOf/${index}`, found))
  }
  // A schema-valued `additionalProperties`, at the path `sample` gives its extra property.
  if (isSchemaObjectNode(node.additionalProperties)) {
    unions(node.additionalProperties, `${at}/extra`, found)
  }
  // Record values, at the paths `sample` gives the entry it builds for each pattern.
  for (const [pattern, child] of Object.entries((node.patternProperties ?? {}) as SchemaNode)) {
    if (recordKey(pattern) !== undefined) {
      unions(child, `${at}/pp:${pattern}`, found)
    }
  }
  return found
}

/** A key matching a record pattern, from the sample strings, or undefined when none does. */
function recordKey(pattern: string): string | undefined {
  const matches = new RegExp(pattern, 'u')
  return [...STRING_CANDIDATES, 'key'].find((candidate) => matches.test(candidate))
}

/** Two samples of the same value combined, objects field by field, so neither loses a branch. */
function mergeSamples(first: Json, second: Json): Json {
  if (!isRecord(first) || !isRecord(second)) {
    return first
  }
  const merged: Record<string, Json> = { ...first }
  for (const [key, value] of Object.entries(second)) {
    merged[key] = Object.hasOwn(merged, key) ? mergeSamples(merged[key], value) : value
  }
  return merged
}

/** A value of the schema's shape, valid where it is easy to be, choosing union branches by `choose`. */
function sample(schema: unknown, choose: Choose, depth = 0, at = '#'): Json {
  // A boolean schema allows anything (true) or nothing (false); either way any value will do.
  if (typeof schema === 'boolean') {
    return 'x'
  }
  const node = (schema ?? {}) as SchemaNode
  if (depth > 24) {
    return null
  }
  if ('const' in node) {
    return node.const as Json
  }
  if (Array.isArray(node.enum)) {
    return node.enum[choose(`${at}/enum`, node.enum.length)] as Json
  }
  const variants = (node.anyOf ?? node.oneOf) as unknown[] | undefined
  if (Array.isArray(variants) && variants.length) {
    const branch = choose(at, variants.length)
    return sample(variants[branch], choose, depth + 1, `${at}/${branch}`)
  }
  // An intersection: one value for each member, merged when they are all objects.
  if (Array.isArray(node.allOf) && node.allOf.length) {
    const members = node.allOf.map((member, index) =>
      sample(member, choose, depth + 1, `${at}/allOf/${index}`),
    )
    return members.reduce((merged, member) => mergeSamples(merged, member))
  }
  switch (Array.isArray(node.type) ? node.type[0] : node.type) {
    case 'object': {
      const value: Record<string, Json> = {}
      for (const [key, child] of Object.entries((node.properties ?? {}) as SchemaNode)) {
        value[key] = sample(child, choose, depth + 1, `${at}/p:${key}`)
      }
      // A valid extra property where extra properties follow a schema.
      if (isSchemaObjectNode(node.additionalProperties)) {
        value.extra_field = sample(node.additionalProperties, choose, depth + 1, `${at}/extra`)
      }
      // One entry per record pattern, so record values are validated and mutated too.
      for (const [pattern, child] of Object.entries((node.patternProperties ?? {}) as SchemaNode)) {
        const key = recordKey(pattern)
        if (key !== undefined && !Object.hasOwn(value, key)) {
          value[key] = sample(child, choose, depth + 1, `${at}/pp:${pattern}`)
        }
      }
      return value
    }
    case 'array': {
      // Tuple slots first, then `items` for the rest, unless `items` is false.
      const slots = Array.isArray(node.prefixItems) ? node.prefixItems : []
      const items = slots.map((slot, index) =>
        sample(slot, choose, depth + 1, `${at}/prefixItems/${index}`),
      )
      if (node.items !== false) {
        const count = Math.max(slots.length ? 0 : 1, Number(node.minItems ?? 1) - slots.length)
        for (let index = 0; index < count; index += 1) {
          // Unique items need different values, so each later item takes the next branch.
          const pick: Choose =
            node.uniqueItems && index
              ? (union, branches) => (choose(union, branches) + index) % branches
              : choose
          items.push(sample(node.items, pick, depth + 1, `${at}/items`))
        }
      }
      // An element for `contains` too, so its branches are validated: merged into the last tuple
      // slot when no more items are allowed, otherwise appended as a valid extra item.
      if (node.contains !== undefined) {
        const branch = sample(node.contains, choose, depth + 1, `${at}/contains`)
        const merge = (item: Json) =>
          isRecord(item) && isRecord(branch) ? { ...item, ...branch } : branch
        if (node.items === false && items.length) {
          items[items.length - 1] = merge(items[items.length - 1])
        } else if (node.items !== false) {
          items.push(merge(sample(node.items, choose, depth + 1, `${at}/items`)))
        }
      }
      return items
    }
    case 'string': {
      if (typeof node.pattern === 'string') {
        const pattern = new RegExp(node.pattern, 'u')
        return STRING_CANDIDATES.find((candidate) => pattern.test(candidate)) ?? 'x'
      }
      return 'x'.repeat(Math.max(1, Number(node.minLength ?? 1)))
    }
    case 'integer':
    case 'number':
      return Number(node.minimum ?? 0)
    case 'boolean':
      return choose(`${at}/boolean`, 2) === 0
    case 'null':
      return null
    default:
      return {}
  }
}

/** The first `limit` paths of `paths`, in the same order, without walking the rest. */
function firstPaths(value: Json, limit: number): string[][] {
  const found: string[][] = []
  function walk(node: Json, prefix: string[]) {
    if (found.length >= limit) {
      return
    }
    found.push(prefix)
    if (node && typeof node === 'object') {
      const entries = Array.isArray(node)
        ? node.map((item, index) => [String(index), item] as const)
        : Object.entries(node)
      for (const [key, item] of entries) {
        walk(item, [...prefix, key])
      }
    }
  }
  walk(value, [])
  return found
}

function edit(value: Json, path: string[], change: (old: Json) => Json | undefined): Json {
  if (!path.length) {
    return change(value) ?? null
  }
  // Only the containers along the path are copied; the rest is shared with the original.
  const copy = (Array.isArray(value) ? [...value] : { ...(value as object) }) as Record<
    string,
    Json
  >
  const updated =
    path.length === 1 ? change(copy[path[0]]) : edit(copy[path[0]], path.slice(1), change)
  if (updated === undefined) {
    delete copy[path[0]]
  } else {
    copy[path[0]] = updated
  }
  return copy
}

function isRecord(value: Json): value is { [key: string]: Json } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function at(value: Json, path: string[]): Json | undefined {
  let current: Json | undefined = value
  for (const key of path) {
    current =
      current && typeof current === 'object' ? (current as Record<string, Json>)[key] : undefined
  }
  return current
}

/** One-field mutations of a sample at its first `limit` paths, one at a time. */
function* mutations(base: Json, limit: number): Generator<Json> {
  for (const path of firstPaths(base, limit)) {
    const leaf = at(base, path)
    yield edit(base, path, () => null)
    if (isRecord(leaf ?? null)) {
      yield edit(base, path, (old) => ({ ...(old as Record<string, Json>), unexpected_field: 'x' }))
    }
    if (path.length && isRecord(at(base, path.slice(0, -1)) ?? null)) {
      yield edit(base, path, () => undefined)
    }
    if (Array.isArray(leaf) && leaf.length) {
      yield edit(base, path, () => [leaf[0], leaf[0]])
      // Below the declared minimum and just over the common item limits, so a dropped
      // `minItems` or `maxItems` is noticed.
      yield edit(base, path, () => [])
      yield edit(base, path, () => leaf.slice(0, -1))
      for (const length of [11, 101]) {
        yield edit(base, path, () =>
          Array.from({ length }, (_, index) => leaf[index % leaf.length]),
        )
      }
    }
    if (typeof leaf === 'number') {
      for (const replacement of [leaf - 1, leaf + 1, -1, 0, 1.5, 30, 31, 100, 101, 1e9]) {
        yield edit(base, path, () => replacement)
      }
    }
    if (typeof leaf === 'string') {
      for (const replacement of [
        ...STRING_CANDIDATES.slice(0, SAMPLE_ONLY_FROM),
        ...MUTATED_STRINGS,
      ]) {
        yield edit(base, path, () => replacement)
      }
    }
  }
}

/**
 * Three seeded samples with mutations at 60 paths, then, for every branch of every union, nested
 * ones included, a sample that reaches it with mutations at its first 2 paths, so each branch
 * gets a valid-shaped value and nearby invalid ones.
 */
function* corpus(
  schema: unknown,
  fixture: Json,
  accepts: (value: Json) => boolean = () => true,
): Generator<Json> {
  yield* [null, 0, 'x', [], {}, fixture]
  // Many branch samples coincide; each distinct base is used once.
  const seen = new Set<string>()
  const emptied = new Set<string>()
  function* around(base: Json, paths: number): Generator<Json> {
    const key = JSON.stringify(base)
    if (seen.has(key)) {
      return
    }
    seen.add(key)
    yield base
    yield* mutations(base, paths)
    // Edits at every depth only around a valid value, where each can change the verdict.
    if (accepts(base)) {
      yield* leafEdits(base, emptied)
    }
  }
  for (const seed of [0, 1, 2]) {
    yield* around(sample(schema, bySeed(seed)), 60)
  }
  for (const [union, branches] of unions(schema)) {
    for (let branch = 0; branch < branches; branch += 1) {
      yield* around(sample(schema, towards(union, branch)), 2)
    }
  }
}

/**
 * The value with each boolean flipped, each number set to 0 and to one more, and each string
 * emptied, in turn, at every depth. These leaves discriminate unions and carry the bounds,
 * patterns and formats a wrong reference changes, so every one is tried regardless of the
 * mutation path budget. Strings are many, so each is emptied once per path in `emptied`, array
 * indices ignored.
 */
function* leafEdits(base: Json, emptied: Set<string>): Generator<Json> {
  function* walk(node: Json, path: string[]): Generator<Json> {
    if (typeof node === 'boolean') {
      yield edit(base, path, () => !node)
    } else if (typeof node === 'number') {
      yield edit(base, path, () => 0)
      yield edit(base, path, () => node + 1)
    } else if (typeof node === 'string' && node !== '') {
      const shape = path.map((segment) => (/^\d+$/.test(segment) ? '*' : segment)).join('/')
      if (!emptied.has(shape)) {
        emptied.add(shape)
        yield edit(base, path, () => '')
      }
    } else if (Array.isArray(node)) {
      for (const [index, child] of node.entries()) {
        yield* walk(child, [...path, String(index)])
      }
    } else if (isRecord(node)) {
      for (const [key, child] of Object.entries(node)) {
        yield* walk(child, [...path, key])
      }
    }
  }
  yield* walk(base, [])
}

/**
 * Issue lists come from the inlined schema by construction, so they are compared for contracts
 * where a shared schema would report differently and for the production callers'.
 */
const ISSUE_CONTRACTS = new Set<string>([
  'RevisionChange',
  'SessionProposeArgs',
  'SessionStageProposeArgs',
  'SessionReadGuideArgs',
  'AgentSessionQuery',
  'AgentSessionCursor',
  'AgentCatalogModel',
  'CaptureSnapshot',
  'ProcessingInputV7',
])

/**
 * Accepted payloads each contract must include, for branches a wrong reference could otherwise
 * hide in: a `question` on attention items, and an NSN match on a candidate.
 */
const REQUIRED_ACCEPTED: [string, string][] = [
  ['AttentionItem', '"question":{'],
  ['BatchAttention', '"question":{'],
  ['MatchCandidate', '5962-01-123-4567'],
  // An unreadable contribution, whose flipped form must be refused.
  ['BatchMatch', '"readable":false'],
  // A populated activity, so its entry references are checked.
  ['BatchActivity', '"id":"outbox:'],
  // A crop region, whose numeric bounds a wrong reference would change.
  ['MediaEdit', '"kind":"select_images"'],
]

function rejects(name: keyof typeof schemas, value: Json): boolean {
  try {
    validate(name, value)
    return false
  } catch (error) {
    assert.equal((error as Error).message, 'invalid_contract')
    return true
  }
}

test('validate and validationIssues behave exactly as validators compiled from the inlined schemas', () => {
  const inlinedAjv = ajv()
  const rewritten = sharedValidationSchemas(schemas)
  const rewrittenAjv = ajv()
  for (const schema of rewritten.shared) {
    rewrittenAjv.addSchema(schema)
  }
  const fixture = JSON.parse(
    readFileSync(new URL('./fixtures/legacy-capture-snapshot.json', import.meta.url), 'utf8'),
  ) as Json

  let compared = 0
  let issueValues = 0
  const withAcceptedSample = new Set<string>()
  const acceptedWithFeature = new Set<string>()
  for (const name of Object.keys(schemas) as (keyof typeof schemas)[]) {
    const inlined: ValidateFunction = inlinedAjv.compile(schemas[name])
    // A contract the rewrite leaves out has no shared form; production compiles it apart.
    const fromShared = Object.hasOwn(rewritten.schemas, name)
      ? rewrittenAjv.compile(rewritten.schemas[name] as SchemaNode)
      : inlined
    for (const value of corpus(schemas[name], fixture, (value) => inlined(value))) {
      const accepted = inlined(value)
      // Built only on a mismatch: serialising every value would dominate the test's time.
      const label = () => `${name} for ${JSON.stringify(value).slice(0, 200)}`
      if (fromShared(value) !== accepted) {
        assert.fail(`shared result differs: ${label()}`)
      }
      if (rejects(name, value) === accepted) {
        assert.fail(`validate differs: ${label()}`)
      }
      if (ISSUE_CONTRACTS.has(name)) {
        const expectedIssues = accepted
          ? []
          : copyValidationIssues(schemas[name], inlined.errors ?? [])
        const issues = validationIssues(name, value)
        if (!isDeepStrictEqual(issues, expectedIssues)) {
          assert.deepEqual(issues, expectedIssues, `issues: ${label()}`)
        }
        issueValues += 1
      }
      if (accepted) {
        withAcceptedSample.add(name)
        for (const [contract, feature] of REQUIRED_ACCEPTED) {
          if (contract === name && JSON.stringify(value).includes(feature)) {
            acceptedWithFeature.add(`${contract} ${feature}`)
          }
        }
      }
      compared += 1
    }
  }
  assert.ok(compared > 100_000, `compared ${compared} values`)
  assert.ok(issueValues > 1_000, `compared issues for ${issueValues} values`)
  // A shared reference in these branches is only checked by a valid payload that reaches it.
  assert.deepEqual(
    REQUIRED_ACCEPTED.map(([contract, feature]) => `${contract} ${feature}`).filter(
      (required) => !acceptedWithFeature.has(required),
    ),
    [],
  )
  // Every contract must see an accepted value, so a wrong reference cannot hide behind rejections.
  assert.deepEqual(
    Object.keys(schemas).filter((name) => !withAcceptedSample.has(name)),
    [],
  )
})

test('a live subscription with a repeated cursor or over 100 cursors is refused', () => {
  const cursor = (id: string) => ({ stream_id: id, sequence: '1' })
  const subscription = (cursors: unknown[]) => ({
    type: 'subscribe',
    protocol: LIVE_PROTOCOL,
    csrf_token: 'a'.repeat(64),
    cursors,
  })
  const first = '10000000-0000-4000-8000-000000000001'
  const second = '10000000-0000-4000-8000-000000000002'

  validate('LiveSubscribe', subscription([cursor(first), cursor(second)]))
  const distinct = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      cursor(`10000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`),
    )
  validate('LiveSubscribe', subscription(distinct(100)))
  assert.throws(() => validate('LiveSubscribe', subscription(distinct(101))), /invalid_contract/)
  assert.throws(
    () => validate('LiveSubscribe', subscription([cursor(first), cursor(first)])),
    /invalid_contract/,
  )
})
