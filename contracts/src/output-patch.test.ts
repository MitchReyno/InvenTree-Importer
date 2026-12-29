import { assert, describe, test } from 'vitest'
import {
  applyOutputPatch,
  OUTPUT_PATCH_MAX_SEGMENTS,
  type OutputPatchDto,
  type OutputPatchRefusal,
} from './output-patch.ts'
import { ImagesV1, ResearchV1 } from './processing.ts'

const output = () => ({
  schema_version: 'research/1',
  subject_id: 'lot',
  summary: 'A quad NAND gate',
  relies_on: { fields: ['identity'], sources: ['photo'] },
  description: { text: 'Quad NAND', confidence: 'low' },
  notes: [{ text: 'first' }, { text: 'second' }, { text: 'third' }],
})

const patched = (patch: OutputPatchDto) => {
  const result = applyOutputPatch(output(), patch)
  assert(result.ok)
  return result.value
}

describe('a patch that applies', () => {
  test('keeps the output whole when it is empty', () => {
    assert.deepEqual(patched([]), output())
  })

  test('sets a member, new or not', () => {
    assert.deepEqual(
      patched([
        { op: 'set', path: ['description', 'confidence'], value: 'high' },
        { op: 'set', path: ['name'], value: '74HC00' },
      ]),
      { ...output(), description: { text: 'Quad NAND', confidence: 'high' }, name: '74HC00' },
    )
  })

  test('replaces a list’s entry, and adds one at its end', () => {
    assert.deepEqual(
      patched([
        { op: 'set', path: ['notes', 1], value: { text: 'changed' } },
        { op: 'set', path: ['notes', 3], value: { text: 'fourth' } },
      ]),
      {
        ...output(),
        notes: [{ text: 'first' }, { text: 'changed' }, { text: 'third' }, { text: 'fourth' }],
      },
    )
  })

  test('removes a member, and an entry with the later ones moving up', () => {
    const { description: _removed, ...rest } = output()
    assert.deepEqual(
      patched([
        { op: 'remove', path: ['description'] },
        { op: 'remove', path: ['notes', 0] },
        { op: 'set', path: ['notes', 0, 'text'], value: 'was second' },
      ]),
      { ...rest, notes: [{ text: 'was second' }, { text: 'third' }] },
    )
  })

  test('changes neither the output nor the patch it was given', () => {
    const before = output()
    const note = { text: 'new' }
    const patch: OutputPatchDto = [
      { op: 'set', path: ['notes', 0], value: note },
      { op: 'set', path: ['notes', 0, 'text'], value: 'newer' },
    ]
    assert(applyOutputPatch(before, patch).ok)
    assert.deepEqual(before, output())
    assert.deepEqual(note, { text: 'new' })
  })
})

describe('a patch that can’t apply', () => {
  test.each<[string, OutputPatchDto[number], OutputPatchRefusal]>([
    [
      'a missing parent',
      { op: 'set', path: ['datasheet', 'url'], value: 'x' },
      'patch_path_missing',
    ],
    [
      'a parent that holds nothing',
      { op: 'set', path: ['summary', 'x'], value: 1 },
      'patch_path_missing',
    ],
    ['an index past the end', { op: 'set', path: ['notes', 4], value: {} }, 'patch_path_missing'],
    ['removing past the last entry', { op: 'remove', path: ['notes', 3] }, 'patch_path_missing'],
    ['removing a missing member', { op: 'remove', path: ['name'] }, 'patch_path_missing'],
    [
      'a member of a list',
      { op: 'set', path: ['notes', 'length'], value: 0 },
      'patch_path_missing',
    ],
    [
      'an index of an object',
      { op: 'set', path: ['description', 0], value: 1 },
      'patch_path_missing',
    ],
    [
      'an inherited member',
      { op: 'set', path: ['constructor', 'name'], value: 1 },
      'patch_path_missing',
    ],
    [
      'the kind',
      { op: 'set', path: ['schema_version'], value: 'images/1' },
      'patch_path_protected',
    ],
    ['the lot', { op: 'remove', path: ['subject_id'] }, 'patch_path_protected'],
    [
      'the reliance',
      { op: 'set', path: ['relies_on', 'fields', 0], value: 'mpn' },
      'patch_path_protected',
    ],
  ])('refuses %s, naming the operation', (_case, operation, refusal) => {
    const valid: OutputPatchDto[number] = { op: 'set', path: ['summary'], value: 'Changed' }
    assert.deepEqual(applyOutputPatch(output(), [valid, operation]), {
      ok: false,
      operation: 1,
      refusal,
    })
    assert(applyOutputPatch(output(), [valid]).ok)
  })
})

interface SchemaNode {
  properties?: Record<string, SchemaNode>
  items?: SchemaNode
  anyOf?: SchemaNode[]
  maxItems?: number
}

/** Ways to hold values that `paths` doesn't follow, so a schema that starts using one fails here. */
const UNFOLLOWED = ['patternProperties', 'allOf', 'oneOf', 'prefixItems', '$ref', 'not']

/** Every path into a schema's values, with the longest list on the way. */
function paths(node: SchemaNode, path: string[] = []): { path: string[]; longest: number }[] {
  assert.doesNotHaveAnyKeys(node, UNFOLLOWED)
  assert.isNotArray(node.items)
  const members = Object.entries(node.properties ?? {}).flatMap(([name, child]) =>
    paths(child, [...path, name]),
  )
  const entries = node.items
    ? paths(node.items, [...path, '0']).map((found) => ({
        ...found,
        longest: Math.max(found.longest, node.maxItems ?? Infinity),
      }))
    : []
  const choices = (node.anyOf ?? []).flatMap((child) => paths(child, path))
  return [{ path, longest: 0 }, ...members, ...entries, ...choices]
}

test.each([
  ['research/1', ResearchV1],
  ['images/1', ImagesV1],
])('a path reaches every value of %s', (_kind, schema) => {
  const found = paths(schema as SchemaNode).filter(({ path }) => path[0] !== 'relies_on')
  assert.isAbove(found.length, 20)
  for (const { path, longest } of found) {
    assert.isAtMost(path.length, OUTPUT_PATCH_MAX_SEGMENTS, path.join('.'))
    assert.isAtMost(longest, 100, path.join('.'))
    for (const segment of path) {
      assert.match(segment, /^(?:0|[a-z][a-z0-9_]{0,63})$/)
    }
  }
})
