import { assert, describe, test } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  effectiveSchema,
  type OpenApiDocument,
  type Operation,
  type PathItem,
  writeContractDigest,
  writeContracts,
} from '../tests/support/write-contracts.ts'
import { CLIENT_LEVEL } from './client-level.ts'
import { schemas } from './index.ts'

interface LedgerEntry {
  level: number
  digest: string
}

type SchemaObject = Record<string, unknown> & { properties: Record<string, SchemaObject> }

const LEDGER = 'contracts/tests/fixtures/client-write-levels.json'
const BATCHES = '/api/v1/batches'
const EDITS = '/api/v1/batches/{id}/edits'
const ORIGINALS = '/api/v1/batches/{batchId}/media/originals'
const HTTP_METHODS = new Set('get put post delete options head patch trace'.split(' '))
const INBOX = '/api/v1/batches/{id}/processing/{jobId}/inbox'

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
}

const document = readJson('../generated/openapi.json') as OpenApiDocument
const ledger = readJson('../tests/fixtures/client-write-levels.json') as LedgerEntry[]
const digest = writeContractDigest(document)

/** The digest of a copy of the document after `change`; the tracked document stays as it is. */
function digestAfter(change: (copy: OpenApiDocument) => void): string {
  const copy = structuredClone(document)
  change(copy)
  return writeContractDigest(copy)
}

function component(copy: OpenApiDocument, name: string): SchemaObject {
  return copy.components.schemas[name] as SchemaObject
}

function post(copy: OpenApiDocument, path: string): Operation {
  return copy.paths[path].post as Operation
}

/** What is wrong with the ledger for this level and digest and how to fix it, or null. */
function ledgerProblem(entries: LedgerEntry[], level: number, current: string): string | null {
  const gap = entries.findIndex(
    (entry, index) => index > 0 && entry.level !== entries[index - 1].level + 1,
  )
  if (gap > 0) {
    return (
      `${LEDGER} goes from level ${entries[gap - 1].level} to ${entries[gap].level}. ` +
      `Levels rise by one. If main took your level, keep main's entries, then set yours and CLIENT_LEVEL to the next one.`
    )
  }
  const last = entries.at(-1)
  if (last?.level === level && last.digest === current) {
    return null
  }
  const append = (next: number) =>
    `append { "level": ${next}, "digest": "${current}" } to ${LEDGER}`
  if (last?.level === level) {
    return [
      `What a browser write accepts or answers changed, but CLIENT_LEVEL is still ${level}.`,
      `1. In contracts/src/client-level.ts set CLIENT_LEVEL to ${level + 1}, and say in its comment what level ${level + 1} sends or reads.`,
      `2. In the same change, ${append(level + 1)}.`,
      `Keep the entries main has: CI refuses an edit to one. If this branch added the level ${level} entry and main has none, set that entry's digest to "${current}" instead.`,
      'To see what changed: git diff origin/main -- contracts/generated/openapi.json',
    ].join('\n')
  }
  if (last && level !== last.level + 1) {
    return (
      `CLIENT_LEVEL is ${level} but the last entry of ${LEDGER} is level ${last.level}. ` +
      `Set CLIENT_LEVEL to ${last.level} if this branch changes no write, or to ${last.level + 1} if it does and ${append(last.level + 1)}.`
    )
  }
  return `CLIENT_LEVEL is ${level} but ${LEDGER} has no entry for it: ${append(level)}.`
}

describe('client-level', () => {
  test('the ledger ends at the current level and the current write contracts', () => {
    const problem = ledgerProblem(ledger, CLIENT_LEVEL, digest)
    assert.isNull(problem, problem ?? '')
  })

  test('every write in the document is covered, and no read is', () => {
    const covered = Object.keys(writeContracts(document).operations)
    const methods = Object.entries(document.paths).flatMap(([path, item]) =>
      Object.keys(item)
        .filter((key) => HTTP_METHODS.has(key))
        .map((method) => `${method.toUpperCase()} ${path}`),
    )
    const writes = methods.filter((name) => !/^(?:GET|HEAD|OPTIONS) /.test(name))

    assert.sameMembers(covered, writes)
    assert.includeMembers(covered, [`POST ${BATCHES}`, 'DELETE /api/v1/inventory-credential'])
    assert.notInclude(covered, `GET ${BATCHES}`)
  })
})

describe('the write contract digest', () => {
  const changes: [string, (copy: OpenApiDocument) => void][] = [
    [
      'a request field',
      (copy) => (component(copy, 'BatchCreate').properties.added = { type: 'string' } as never),
    ],
    [
      'a constraint on a request field named title',
      (copy) => (component(copy, 'BatchCreate').properties.title = { type: 'null' } as never),
    ],
    [
      'a component reached only through other components',
      (copy) => (component(copy, 'CaptureCatalogueDraftRecord').minProperties = 1),
    ],
    ['a path parameter', (copy) => (copy.paths[EDITS].parameters![0].schema = { type: 'string' })],
    [
      'an operation parameter that replaces a path parameter',
      (copy) => {
        const [shared] = copy.paths[EDITS].parameters!
        post(copy, EDITS).parameters = [{ ...shared, schema: { type: 'string' } }]
      },
    ],
    ['a required header', (copy) => (post(copy, ORIGINALS).parameters![0].required = false)],
    ['whether a body is required', (copy) => (post(copy, BATCHES).requestBody!.required = false)],
    [
      'a media constraint',
      (copy) =>
        (post(copy, ORIGINALS).requestBody!.content['application/octet-stream'][
          'x-intake-max-bytes'
        ] = 1),
    ],
    [
      'a field a success answers with',
      (copy) =>
        (component(copy, 'SessionInboxReceipt').properties.added = { type: 'string' } as never),
    ],
    [
      'a success status',
      (copy) => {
        const { responses } = post(copy, BATCHES)
        responses['200'] = responses['201']
        delete responses['201']
      },
    ],
    ['the shared error', (copy) => (component(copy, 'ErrorDto').properties.added = {} as never)],
    ['a removed write', (copy) => delete copy.paths[BATCHES].post],
    [
      'an added write',
      (copy) => (copy.paths['/api/v1/added'] = { post: post(copy, BATCHES) } as PathItem),
    ],
  ]

  test.each(changes)('moves with %s', (_name, change) => {
    assert.notStrictEqual(digestAfter(change), digest)
  })

  const unchanged: [string, (copy: OpenApiDocument) => void][] = [
    [
      'annotations',
      (copy) => {
        Object.assign(component(copy, 'BatchCreate'), {
          description: 'Reworded.',
          title: 'Reworded',
          $comment: 'Reworded.',
          examples: [{}],
        })
        const { properties } = component(copy, 'BatchCreate')
        const title = effectiveSchema(properties.title, copy.components.schemas) as SchemaObject
        properties.title = { ...title, description: 'Reworded.' }
        copy.paths[EDITS].parameters![0].description = 'Reworded.'
      },
    ],
    [
      'a deadline',
      (copy) => (post(copy, BATCHES)['x-intake-client'] = { timeoutMs: 1, errorMode: 'typed' }),
    ],
    ['a read', (copy) => delete copy.paths[BATCHES].get],
    [
      'a nested schema written out in place of its reference',
      (copy) => {
        const { catalogue_drafts: drafts } = component(copy, 'CaptureSnapshot').properties
        drafts.items = structuredClone(component(copy, 'CaptureCatalogueDraftRecord'))
      },
    ],
    [
      'the order keys are written in',
      (copy) => {
        const { properties } = component(copy, 'BatchCreate')
        const reversed = Object.fromEntries(Object.entries(properties).reverse())
        component(copy, 'BatchCreate').properties = reversed
      },
    ],
  ]

  test.each(unchanged)('stays with %s', (_name, change) => {
    assert.strictEqual(digestAfter(change), digest)
  })

  test('refuses a reference it cannot write out', () => {
    const missing = { $ref: '#/components/schemas/Missing' }
    assert.throws(
      () => digestAfter((copy) => (copy.components.schemas.BatchCreate = missing)),
      /unsupported_schema_reference/,
    )
    assert.throws(
      () => digestAfter((copy) => (component(copy, 'BatchCreate').unknownKeyword = missing)),
      /unresolved_schema_reference/,
    )
  })
})

describe('the ledger', () => {
  const first = { level: 7, digest: 'a' }

  test('accepts the current entry, a first entry at any level and a level that changes nothing', () => {
    assert.isNull(ledgerProblem([first], 7, 'a'))
    assert.isNull(ledgerProblem([first, { level: 8, digest: 'b' }], 8, 'b'))
    assert.isNull(ledgerProblem([first, { level: 8, digest: 'a' }], 8, 'a'))
  })

  test('a changed write says to raise the level and which entry to append', () => {
    const problem = ledgerProblem([first], 7, 'b')
    assert.include(problem, 'set CLIENT_LEVEL to 8')
    assert.include(problem, `append { "level": 8, "digest": "b" } to ${LEDGER}`)
  })

  test('a raised level says which entry to append', () => {
    const entry = `append { "level": 8, "digest": "b" } to ${LEDGER}`
    assert.include(ledgerProblem([first], 8, 'b'), entry)
    assert.include(ledgerProblem([], 8, 'b'), entry)
  })

  test('a level behind the ledger, or more than one ahead of it, names the level to use', () => {
    const entries = [first, { level: 8, digest: 'b' }]
    assert.include(ledgerProblem(entries, 7, 'b'), 'Set CLIENT_LEVEL to 8')
    assert.include(ledgerProblem([first], 9, 'b'), 'or to 8 if it does')
  })

  test('levels that repeat or skip are refused', () => {
    assert.include(ledgerProblem([first, { level: 7, digest: 'b' }], 7, 'b'), 'rise by one')
    assert.include(ledgerProblem([first, { level: 9, digest: 'b' }], 9, 'b'), 'rise by one')
  })
})

// A tab of any level can have its committed receipt replayed, so neither schema can move.
describe('the replayed inbox receipt', () => {
  const frozen: [keyof typeof schemas, string][] = [
    ['SessionInboxSubmission', '../tests/fixtures/inbox-replay-request.json'],
    ['SessionInboxReceipt', '../tests/fixtures/inbox-receipt-response.json'],
  ]

  test.each(frozen)('%s keeps its frozen shape', (name, path) => {
    const current = effectiveSchema(document.components.schemas[name], document.components.schemas)
    assert.deepEqual(
      current,
      readJson(path),
      `${name} is replayed to tabs of every level, so its shape is frozen in ${path}. ` +
        'Undo the change, or give the replay a version of its own first.',
    )
  })

  test('the inbox route uses the frozen schemas', () => {
    const { requestBody, responses } = post(document, INBOX)
    const reference = (name: string) => ({ $ref: `#/components/schemas/${name}` })

    assert.deepEqual(
      requestBody!.content['application/json'].schema,
      reference('SessionInboxSubmission'),
    )
    assert.deepEqual(
      responses['200'].content!['application/json'].schema,
      reference('SessionInboxReceipt'),
    )
  })
})
