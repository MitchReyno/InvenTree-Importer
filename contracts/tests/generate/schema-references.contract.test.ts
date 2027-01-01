import { assert, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { schemas } from '../../src/index.ts'

const { componentSchemas } = createRequire(import.meta.url)(
  '../../scripts/schema-references.cjs',
) as { componentSchemas: (schemas: Record<string, unknown>) => Record<string, unknown> }

const PREFIX = '#/components/schemas/'
const label = { type: 'string', maxLength: 64 }
const part = { type: 'object', required: ['label'], properties: { label } }

/** The document's schema with every reference written out again. */
function resolved(node: unknown, components: Record<string, unknown>): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => resolved(item, components))
  }
  if (typeof node !== 'object' || node === null) {
    return node
  }
  if ('$ref' in node) {
    assert.deepEqual(Object.keys(node), ['$ref'])
    const name = String(node.$ref).slice(PREFIX.length)
    assert.property(components, name)
    return resolved(components[name], components)
  }
  return Object.fromEntries(
    Object.entries(node).map(([key, value]) => [key, resolved(value, components)]),
  )
}

test('a nested copy of a registered schema becomes a reference, at any depth', () => {
  const registry = {
    Batch: {
      type: 'object',
      properties: {
        first: structuredClone(part),
        rest: { type: 'array', items: { anyOf: [structuredClone(part), { type: 'null' }] } },
      },
    },
    Part: part,
    Label: label,
  }
  const before = structuredClone(registry)

  assert.deepEqual(componentSchemas(registry), {
    Batch: {
      type: 'object',
      properties: {
        first: { $ref: `${PREFIX}Part` },
        rest: { type: 'array', items: { anyOf: [{ $ref: `${PREFIX}Part` }, { type: 'null' }] } },
      },
    },
    Part: {
      type: 'object',
      required: ['label'],
      properties: { label: { $ref: `${PREFIX}Label` } },
    },
    Label: label,
  })
  assert.deepEqual(registry, before)
})

test('a schema registered twice is written out once, under its first name', () => {
  const components = componentSchemas({
    First: part,
    Second: structuredClone(part),
    User: { type: 'array', items: part },
  })

  assert.deepEqual(components, {
    First: part,
    Second: { $ref: `${PREFIX}First` },
    User: { type: 'array', items: { $ref: `${PREFIX}First` } },
  })
})

test('a schema that differs, and data shaped like a schema, stay written out', () => {
  const registry = {
    Label: label,
    Holder: {
      type: 'object',
      properties: {
        described: { ...label, description: 'Shown on the packet.' },
        fixed: { const: label, enum: [label], default: label },
      },
    },
  }

  assert.deepEqual(componentSchemas(registry), registry)
})

test('the generated document resolves to the registered schemas', () => {
  const document = JSON.parse(
    readFileSync(new URL('../../generated/openapi.json', import.meta.url), 'utf8'),
  ) as { components: { schemas: Record<string, unknown> } }
  const components = document.components.schemas

  assert.deepEqual(Object.keys(components), Object.keys(schemas))
  assert.nestedPropertyVal(
    components,
    'CaptureSnapshot.properties.catalogue_drafts.items.$ref',
    `${PREFIX}CaptureCatalogueDraftRecord`,
  )
  for (const [name, schema] of Object.entries(schemas)) {
    // Compared as text, so key order counts too.
    assert.isTrue(
      JSON.stringify(resolved(components[name], components)) === JSON.stringify(schema),
      name,
    )
  }
})
