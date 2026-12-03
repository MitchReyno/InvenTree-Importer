import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Ajv2020, type ValidateFunction } from 'ajv/dist/2020.js'
import { Type } from '@sinclair/typebox'
import { schemas, validate, validationIssues } from '../src/index.ts'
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
  'x',
]
// Boundary strings that match common patterns but break formats or ranges.
const MUTATED_STRINGS = ['9223372036854775808', '9223372036854775807', '-1', '', 'X'.repeat(300)]

/** A value of the schema's shape, valid where it is easy to be, choosing union branch `seed`. */
function sample(schema: unknown, seed: number, depth = 0): Json {
  const node = (schema ?? {}) as SchemaNode
  if (depth > 24) {
    return null
  }
  if ('const' in node) {
    return node.const as Json
  }
  if (Array.isArray(node.enum)) {
    return node.enum[seed % node.enum.length] as Json
  }
  const variants = (node.anyOf ?? node.oneOf) as unknown[] | undefined
  if (Array.isArray(variants) && variants.length) {
    return sample(variants[seed % variants.length], seed, depth + 1)
  }
  switch (Array.isArray(node.type) ? node.type[0] : node.type) {
    case 'object': {
      const value: Record<string, Json> = {}
      for (const [key, child] of Object.entries((node.properties ?? {}) as SchemaNode)) {
        value[key] = sample(child, seed, depth + 1)
      }
      return value
    }
    case 'array': {
      const count = Math.max(1, Number(node.minItems ?? 1))
      return Array.from({ length: count }, (_, index) =>
        sample(node.items, seed + index, depth + 1),
      )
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
      return seed % 2 === 0
    case 'null':
      return null
    default:
      return {}
  }
}

function paths(value: Json, prefix: string[] = []): string[][] {
  if (value && typeof value === 'object') {
    const children = Array.isArray(value)
      ? value.map((item, index) => paths(item, [...prefix, String(index)]))
      : Object.entries(value).map(([key, item]) => paths(item, [...prefix, key]))
    return [prefix, ...children.flat()]
  }
  return [prefix]
}

function edit(value: Json, path: string[], change: (old: Json) => Json | undefined): Json {
  if (!path.length) {
    return change(value) ?? null
  }
  const copy = structuredClone(value) as Record<string, Json>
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

/** One-field mutations of a sample at its first `limit` paths. */
function mutations(base: Json, limit: number): Json[] {
  const values: Json[] = []
  for (const path of paths(base).slice(0, limit)) {
    const leaf = at(base, path)
    values.push(edit(base, path, () => null))
    if (isRecord(leaf ?? null)) {
      values.push(
        edit(base, path, (old) => ({ ...(old as Record<string, Json>), unexpected_field: 'x' })),
      )
    }
    if (path.length && isRecord(at(base, path.slice(0, -1)) ?? null)) {
      values.push(edit(base, path, () => undefined))
    }
    if (Array.isArray(leaf) && leaf.length) {
      values.push(edit(base, path, () => [leaf[0], leaf[0]]))
    }
    if (typeof leaf === 'number') {
      for (const replacement of [leaf - 1, leaf + 1, -1, 0, 1.5, 30, 31, 100, 101, 1e9]) {
        values.push(edit(base, path, () => replacement))
      }
    }
    if (typeof leaf === 'string') {
      for (const replacement of [...STRING_CANDIDATES, ...MUTATED_STRINGS]) {
        values.push(edit(base, path, () => replacement))
      }
    }
  }
  return values
}

/** The most alternatives any union in the schema has. */
function widestUnion(schema: unknown): number {
  if (!schema || typeof schema !== 'object') {
    return 0
  }
  const node = schema as SchemaNode
  const own = [node.anyOf, node.oneOf].reduce<number>(
    (widest, variants) => (Array.isArray(variants) ? Math.max(widest, variants.length) : widest),
    0,
  )
  return Object.values(node).reduce<number>(
    (widest, child) =>
      Math.max(
        widest,
        Array.isArray(child) ? Math.max(0, ...child.map(widestUnion)) : widestUnion(child),
      ),
    own,
  )
}

/**
 * Samples for every union choice up to the widest union (40 at most): the first three with
 * mutations at 60 paths, the rest with mutations at their first 10, so each alternative gets a
 * valid-shaped sample and nearby invalid ones.
 */
function corpus(schema: unknown, fixture: Json): Json[] {
  const values: Json[] = [null, 0, 'x', [], {}, fixture]
  const seeds = Math.min(40, Math.max(3, widestUnion(schema)))
  for (let seed = 0; seed < seeds; seed += 1) {
    const base = sample(schema, seed)
    values.push(base, ...mutations(base, seed < 3 ? 60 : 10))
  }
  return values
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
  for (const name of Object.keys(schemas) as (keyof typeof schemas)[]) {
    const inlined: ValidateFunction = inlinedAjv.compile(schemas[name])
    // A contract the rewrite leaves out has no shared form; production compiles it apart.
    const fromShared = Object.hasOwn(rewritten.schemas, name)
      ? rewrittenAjv.compile(rewritten.schemas[name] as SchemaNode)
      : inlined
    for (const value of corpus(schemas[name], fixture)) {
      const accepted = inlined(value)
      const label = `${name} for ${JSON.stringify(value).slice(0, 200)}`
      assert.equal(fromShared(value), accepted, `shared result: ${label}`)
      assert.equal(rejects(name, value), !accepted, `validate: ${label}`)
      if (ISSUE_CONTRACTS.has(name)) {
        const expectedIssues = accepted
          ? []
          : copyValidationIssues(schemas[name], inlined.errors ?? [])
        assert.deepEqual(validationIssues(name, value), expectedIssues, `issues: ${label}`)
        issueValues += 1
      }
      if (accepted) {
        withAcceptedSample.add(name)
      }
      compared += 1
    }
  }
  assert.ok(compared > 100_000, `compared ${compared} values`)
  assert.ok(issueValues > 1_000, `compared issues for ${issueValues} values`)
  // Most contracts must see accepted values, so acceptance regressions are exercised too.
  assert.ok(
    withAcceptedSample.size >= 280,
    `contracts with an accepted sample: ${withAcceptedSample.size}`,
  )
})

test('a live subscription with a repeated cursor or over 100 cursors is refused', () => {
  const cursor = (id: string) => ({ stream_id: id, sequence: '1' })
  const subscription = (cursors: unknown[]) => ({
    type: 'subscribe',
    protocol: 'bench-intake-live/1',
    csrf_token: 'a'.repeat(64),
    batch_id: null,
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
