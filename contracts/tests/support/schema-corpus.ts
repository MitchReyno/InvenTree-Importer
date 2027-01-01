import assert from 'node:assert/strict'
import { Ajv2020 } from 'ajv/dist/2020.js'
import { schemas, validate } from '../../src/index.ts'
import { validInt64 } from '../../src/scalars.ts'

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export type SchemaNode = Record<string, unknown>

export function ajv({ allErrors = false } = {}) {
  const instance = new Ajv2020({
    strict: true,
    allErrors,
    coerceTypes: false,
    useDefaults: false,
    removeAdditional: false,
  })
  instance.addFormat('int64', validInt64)
  return instance
}

export const STRING_CANDIDATES = [
  '10000000-0000-4000-8000-000000000001',
  'a'.repeat(64),
  'a'.repeat(32),
  '1',
  '0',
  '2026-12-03T10:00:00.000Z',
  '2026-12-03T10:00:00Z',
  'image/png',
  'https://example.com/datasheet',
  '/batches',
  'stock.change',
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
  'sk-ant-api03-sample-credential',
  'sk-proj-sample-credential',
]
// The strings above that only fill patterns, and are not worth trying at every string leaf.
export const SAMPLE_ONLY_FROM = STRING_CANDIDATES.indexOf('2026-01-15')
// Boundary strings that match common patterns but break formats or ranges.
export const MUTATED_STRINGS = [
  '9223372036854775808',
  '9223372036854775807',
  '-1',
  '',
  'X'.repeat(300),
]

/**
 * Picks a union's branch, given the union's position in the schema and its branch count. Seed
 * choices take branch `seed` everywhere; path choices aim at one branch of one union.
 */
export type Choose = (union: string, branches: number) => number

export function isSchemaObjectNode(value: unknown): value is SchemaNode {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function bySeed(seed: number): Choose {
  return (_, branches) => seed % branches
}

/** Chooses `branch` at `target`, the branch leading to `target` above it, and the first elsewhere. */
export function towards(target: string, branch: number): Choose {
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

/** Whether a node's union branches sit beside properties of its own, as one-field-required rules do. */
function besideProperties(node: SchemaNode) {
  return isSchemaObjectNode(node.properties) && Object.keys(node.properties).length > 0
}

/** Every union's position in the schema, as `sample` names them, with its branch count. */
export function unions(
  schema: unknown,
  at = '#',
  found: [string, number][] = [],
): [string, number][] {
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
    // Branches beside an object's own properties constrain it; the properties are still walked.
    if (!besideProperties(node)) {
      return found
    }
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
export function recordKey(pattern: string): string | undefined {
  const matches = new RegExp(pattern, 'u')
  return [...STRING_CANDIDATES, 'key'].find((candidate) => matches.test(candidate))
}

/** Two samples of the same value combined, objects field by field, so neither loses a branch. */
export function mergeSamples(first: Json, second: Json): Json {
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
export function sample(schema: unknown, choose: Choose, depth = 0, at = '#'): Json {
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
    const chosen = sample(variants[branch], choose, depth + 1, `${at}/${branch}`)
    if (!besideProperties(node)) {
      return chosen
    }
    // The object's own value, with whatever the chosen branch adds to it.
    const { anyOf: _any, oneOf: _one, ...own } = node
    return mergeSamples(sample(own, choose, depth, at), chosen)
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
export function firstPaths(value: Json, limit: number): string[][] {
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

export function edit(value: Json, path: string[], change: (old: Json) => Json | undefined): Json {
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

export function isRecord(value: Json): value is { [key: string]: Json } {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function at(value: Json, path: string[]): Json | undefined {
  let current: Json | undefined = value
  for (const key of path) {
    current =
      current && typeof current === 'object' ? (current as Record<string, Json>)[key] : undefined
  }
  return current
}

/** One-field mutations of a sample at its first `limit` paths, one at a time. */
export function* mutations(base: Json, limit: number): Generator<Json> {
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
 * gets a valid-shaped value and nearby invalid ones. `editStep` thins only the edited values:
 * every sample is given, and every edit of the first, which tries each bound near it. Around the
 * others, one edit in `editStep` is.
 */
export function* corpus(
  schema: unknown,
  fixture: Json,
  accepts: (value: Json) => boolean = () => true,
  editStep = 1,
): Generator<Json> {
  yield* [null, 0, 'x', [], {}, fixture]
  // Many branch samples coincide; each distinct base is used once.
  const seen = new Set<string>()
  // Counted over the whole corpus, so samples with few edits still take their share.
  let edits = 0
  function* thinned(values: Generator<Json>): Generator<Json> {
    for (const value of values) {
      if (seen.size === 1 || edits % editStep === 0) {
        yield value
      }
      edits += 1
    }
  }
  const emptied = new Set<string>()
  function* around(base: Json, paths: number): Generator<Json> {
    const key = JSON.stringify(base)
    if (seen.has(key)) {
      return
    }
    seen.add(key)
    yield base
    yield* thinned(mutations(base, paths))
    // Edits at every depth only around a valid value, where each can change the verdict.
    if (accepts(base)) {
      yield* thinned(leafEdits(base, emptied))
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
export function* leafEdits(base: Json, emptied: Set<string>): Generator<Json> {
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

/** Whether `validate` refuses a value, checking it refuses with the contract error. */
export function rejects(name: keyof typeof schemas, value: Json): boolean {
  try {
    validate(name, value)
    return false
  } catch (error) {
    assert.equal((error as Error).message, 'invalid_contract')
    return true
  }
}
