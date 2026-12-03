import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js'
import { schemas } from '../src/index.ts'
import { validInt64 } from '../src/scalars.ts'
import { sharedValidationSchemas } from '../src/validation-schemas.ts'

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
type SchemaNode = Record<string, unknown>

const OPTIONS = {
  strict: true,
  allErrors: false,
  coerceTypes: false,
  useDefaults: false,
  removeAdditional: false,
} as const

function ajv() {
  const instance = new Ajv2020(OPTIONS)
  instance.addFormat('int64', validInt64)
  return instance
}

function plain(value: unknown): SchemaNode {
  return JSON.parse(JSON.stringify(value)) as SchemaNode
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
  assert.deepEqual(
    sharedValidationSchemas({ A: { items: shared }, B: { items: shared } }).shared[0].$id,
    id,
  )
})

test('data keywords and small sub-schemas are never replaced', () => {
  // Object-valued data that would qualify for sharing if it were wrongly read as a schema.
  const data = { kind: 'fixed', text: 'v'.repeat(240) }
  const small = { type: 'string', maxLength: 8 }
  const properties = { x: small, y: small }
  const input = {
    A: { const: data, enum: [data], required: ['x', 'y'], properties },
    B: { const: data, enum: [data], required: ['x', 'y'], properties },
  }

  const rewritten = sharedValidationSchemas(input)

  assert.deepEqual(rewritten.shared, [])
  assert.deepEqual(rewritten.schemas, input)
})

test('a shared schema references the shared schemas nested in it', () => {
  const inner = largeObject('code')
  const outer = { type: 'object', properties: { inner, extra: { type: 'array', items: inner } } }
  const rewritten = sharedValidationSchemas({ A: { anyOf: [outer] }, B: { not: outer } })

  const innerShared = rewritten.shared.find(
    (schema) => schema.type === 'object' && !('inner' in (schema.properties as SchemaNode)),
  )
  const outerShared = rewritten.shared.find(
    (schema) => 'inner' in (schema.properties as SchemaNode),
  )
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

function edit(value: Json, path: string[], change: (old: Json) => Json): Json {
  if (!path.length) {
    return change(value)
  }
  const copy = structuredClone(value) as Record<string, Json>
  copy[path[0]] = edit(copy[path[0]], path.slice(1), change)
  return copy
}

/** Samples for several union choices, then each path nulled and each object given an unknown key. */
function corpus(schema: unknown): Json[] {
  const values: Json[] = [null, 0, 'x', [], {}]
  for (const seed of [0, 1, 2]) {
    const base = sample(schema, seed)
    values.push(base)
    for (const path of paths(base).slice(0, 200)) {
      values.push(edit(base, path, () => null))
      values.push(
        edit(base, path, (old) =>
          old && typeof old === 'object' && !Array.isArray(old)
            ? { ...old, unexpected_field: 'x' }
            : old,
        ),
      )
    }
  }
  return values
}

function firstError(
  validator: ValidateFunction,
): Pick<ErrorObject, 'instancePath' | 'keyword' | 'params'> | null {
  const error = validator.errors?.[0]
  return error
    ? { instancePath: error.instancePath, keyword: error.keyword, params: error.params }
    : null
}

test('validators built from shared schemas accept, reject and report exactly as inlined ones', () => {
  const inlinedAjv = ajv()
  const rewrittenAjv = ajv()
  const rewritten = sharedValidationSchemas(
    Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, plain(schema)])),
  )
  for (const schema of rewritten.shared) {
    rewrittenAjv.addSchema(schema)
  }
  const fixture = JSON.parse(
    readFileSync(new URL('./fixtures/legacy-capture-snapshot.json', import.meta.url), 'utf8'),
  ) as Json

  let compared = 0
  for (const [name, schema] of Object.entries(schemas)) {
    const inlined = inlinedAjv.compile(schema)
    const fromShared = rewrittenAjv.compile(rewritten.schemas[name] as SchemaNode)
    for (const value of [...corpus(schema), fixture]) {
      const expected = inlined(value)
      assert.equal(
        fromShared(value),
        expected,
        `${name} result for ${JSON.stringify(value).slice(0, 200)}`,
      )
      assert.deepEqual(firstError(fromShared), firstError(inlined), `${name} first error`)
      compared += 1
    }
  }
  assert.ok(compared > 10_000, `compared ${compared} values`)
})
