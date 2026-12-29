import { assert, test } from 'vitest'
import { Type } from '@sinclair/typebox'
import { LIVE_PROTOCOL, schemas, validate } from './index.ts'
import { sharedValidationSchemas } from './validation-schemas.ts'
import {
  ajv,
  STRING_CANDIDATES,
  isSchemaObjectNode,
  recordKey,
  edit,
  isRecord,
  corpus,
  rejects,
} from '../tests/support/schema-corpus.ts'
import type { SchemaNode } from '../tests/support/schema-corpus.ts'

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

  assert.strictEqual(rewritten.shared.length, 1)
  const id = rewritten.shared[0].$id
  assert.strictEqual(id, 'urn:bench-intake:schema:1')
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

test('every keyword that a reference could change the meaning of leaves its contract out', () => {
  const keywords = ['$ref', '$id', '$defs', '$anchor', '$dynamicRef', '$dynamicAnchor']
  keywords.push('$recursiveRef', '$recursiveAnchor', '$vocabulary', 'definitions')
  keywords.push('unevaluatedProperties', 'unevaluatedItems')
  const nested = (keyword: string) => ({
    type: 'object',
    properties: { a: { type: 'object', [keyword]: {} } },
  })
  const rewritten = sharedValidationSchemas({
    ...Object.fromEntries(keywords.map((keyword) => [keyword, nested(keyword)])),
    // Only the whole keyword counts, and only as a key.
    Near: nested('xdefinitions'),
    Value: { type: 'string', enum: keywords },
  })
  assert.deepEqual(Object.keys(rewritten.schemas), ['Near', 'Value'])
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
      assert.strictEqual(validator(value), inline(value), `${name} for ${JSON.stringify(value)}`)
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
  assert.strictEqual(rewritten.shared.length, 1)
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
      assert.strictEqual(fromShared(value), inline(value), `${name} for ${JSON.stringify(value)}`)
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
    assert.strictEqual(branch.$ref, undefined)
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
    assert.strictEqual(sharedValidationSchemas(input).shared.length, 1)
  } finally {
    delete (Array.prototype as { toJSON?: unknown }).toJSON
  }
  assert.strictEqual(sharedValidationSchemas(input).shared.length, 2)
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

test('a schema is read afresh by each rewrite, and only by the keys a copy keeps', () => {
  const fragment = () => ({ type: 'object', description: 's'.repeat(240) }) as SchemaNode
  const [first, second] = [fragment(), fragment()]
  const both = {
    A: { type: 'object', properties: { x: first } },
    B: { type: 'object', properties: { x: second } },
  }
  assert.lengthOf(sharedValidationSchemas(both).shared, 1)
  // Equal but separate objects, which Ajv may tell apart.
  first.const = { kind: 'a' }
  second.const = { kind: 'a' }
  assert.isEmpty(sharedValidationSchemas(both).shared)

  const hidden = Object.defineProperty({ type: 'array' }, 'items', {
    value: { type: 'object', dependencies: {} },
  })
  assert.deepEqual(Object.keys(sharedValidationSchemas({ Hidden: hidden }).schemas), ['Hidden'])
})

test('an inherited toJSON hook that adds a keyword leaves the later contract out', () => {
  const fragment = { type: 'object', description: 'h'.repeat(240) } as SchemaNode
  const contracts = {
    First: { type: 'object', properties: { x: fragment } },
    Second: { type: 'object', title: 'Second', properties: { x: fragment } },
  }
  Object.defineProperty(Object.prototype, 'toJSON', {
    configurable: true,
    value(this: SchemaNode) {
      if (this === contracts.Second) {
        fragment.dependencies = {}
      }
      return this
    },
  })
  let rewritten
  try {
    rewritten = sharedValidationSchemas(contracts)
  } finally {
    Reflect.deleteProperty(Object.prototype, 'toJSON')
  }
  assert.notProperty(rewritten.schemas, 'Second')
})

test('an inherited toJSON hook that changes a schema mid-walk is counted from its copy', () => {
  const text = { type: 'string', description: 't'.repeat(240) } as SchemaNode
  const parent: SchemaNode = {
    type: 'object',
    properties: { x: text },
    additionalProperties: false,
  }
  Object.defineProperty(Object.prototype, 'toJSON', {
    configurable: true,
    value(this: unknown, key: string) {
      if (this === text && key === '') {
        parent.additionalProperties = text
      }
      return this
    },
  })
  let rewritten
  try {
    rewritten = sharedValidationSchemas({ Parent: parent })
  } finally {
    Reflect.deleteProperty(Object.prototype, 'toJSON')
  }
  assert.isEmpty(rewritten.shared)
})

test('a keyword every object inherits is walked, as it is in the rewritten copy', () => {
  Object.defineProperty(Object.prototype, 'items', {
    configurable: true,
    writable: true,
    value: { type: 'array', items: false, dependencies: {} },
  })
  let rewritten
  try {
    rewritten = sharedValidationSchemas({ List: { type: 'array' } })
  } finally {
    Reflect.deleteProperty(Object.prototype, 'items')
  }
  assert.isEmpty(rewritten.schemas)
})

test('an inherited toJSON hook that hides a whole contract fails the rewrite', () => {
  const contract = { type: 'object', $id: 'urn:own', properties: {} }
  Object.defineProperty(Object.prototype, 'toJSON', {
    configurable: true,
    value(this: SchemaNode) {
      return this === contract ? undefined : this
    },
  })
  let failure: unknown
  try {
    sharedValidationSchemas({ Hidden: contract })
  } catch (error) {
    failure = error
  } finally {
    Reflect.deleteProperty(Object.prototype, 'toJSON')
  }
  // The caller then compiles every contract from its original schema.
  assert.instanceOf(failure, TypeError)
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
  // No own keys and an ordinary prototype, yet `JSON.stringify` reads the boxed value, not `{}`.
  const boxed = [false, 0, '', 0n].map((value) =>
    Object.setPrototypeOf(Object(value), Object.prototype),
  )
  // A tag of its own hides what kind of box it is.
  const tagged = Object.assign(Object.setPrototypeOf(new Number(1), Object.prototype), {
    [Symbol.toStringTag]: 'Object',
  })
  const repeated = (example: unknown) => {
    const fragment = { type: 'object', description: 'b'.repeat(240), examples: [example] }
    return { type: 'object', properties: { a: fragment, b: fragment } }
  }

  const contracts = Object.fromEntries(
    [...boxed, tagged].map((value, index) => [`Boxed${index}`, repeated(value)]),
  )
  const rewritten = sharedValidationSchemas({ ...contracts, Empty: repeated({}) })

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
  assert.strictEqual(rewritten.shared.length, 1)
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
  assert.strictEqual(ajv().compile(rewritten.schemas.B as SchemaNode)({ a: own }), true)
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
  assert.strictEqual(rejects('ResearchV1', valid), false)
  const badDigest = edit(valid, ['datasheet', 'version', 'sha256'], () => 'not-a-digest')
  assert.strictEqual(rejects('ResearchV1', badDigest), true)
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
  assert.strictEqual(rewritten.shared.length, 1)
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
  assert.strictEqual(rewritten.shared.length, 1)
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
