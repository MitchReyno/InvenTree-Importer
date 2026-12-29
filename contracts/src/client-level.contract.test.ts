import { assert, describe, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import {
  LEDGER,
  type LedgerEntry,
  ledgerRepair,
  repairSteps,
} from '../tests/support/client-level-ledger.ts'
import {
  effectiveSchema,
  type OpenApiDocument,
  type Operation,
  writeContractDigest,
  writeContracts,
} from '../tests/support/write-contracts.ts'
import { CLIENT_LEVEL } from './client-level.ts'

const HTTP_METHODS = new Set('get put post delete options head patch trace'.split(' '))
const INBOX = '/api/v1/batches/{id}/processing/{jobId}/inbox'

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'))
}

const document = readJson('../generated/openapi.json') as OpenApiDocument
const ledger = readJson('../tests/fixtures/client-write-levels.json') as LedgerEntry[]

const frozenInbox = {
  request: readJson('../tests/fixtures/inbox-replay-request.json'),
  response: readJson('../tests/fixtures/inbox-receipt-response.json'),
}

function inboxMedia(source: OpenApiDocument) {
  const inbox = source.paths[INBOX]?.post as Operation | undefined
  return {
    request: inbox?.requestBody?.content['application/json'],
    response: inbox?.responses['200']?.content?.['application/json'],
  }
}

/** Whether the inbox still takes and answers what a tab of any level sends and reads. */
function inboxKept(source: OpenApiDocument) {
  const { request, response } = inboxMedia(source)
  const { schemas } = source.components
  return (
    request !== undefined &&
    response !== undefined &&
    isDeepStrictEqual(effectiveSchema(request.schema, schemas), frozenInbox.request) &&
    isDeepStrictEqual(effectiveSchema(response.schema, schemas), frozenInbox.response)
  )
}

/**
 * What to do about a changed document, or null. The one source of advice, so its steps can't
 * contradict another failure's: a new level can't protect the inbox, so that comes first.
 */
function diagnosis(source: OpenApiDocument, entries: LedgerEntry[], level: number) {
  if (!inboxKept(source)) {
    return (
      `The request or receipt of POST ${INBOX} changed. The receipt is replayed to tabs of every level, ` +
      'so both are frozen in contracts/tests/fixtures/inbox-*.json and a new CLIENT_LEVEL does not help. ' +
      'Undo the change, or give the replay a version of its own first. Leave CLIENT_LEVEL and the ledger ' +
      'until then, and run this test again.\n' +
      'To see what changed: git diff origin/main -- contracts/generated/openapi.json'
    )
  }
  const repair = ledgerRepair(entries, level, writeContractDigest(source))
  return repair && repairSteps(repair, entries)
}

describe('client-level', () => {
  test('the write contracts keep the frozen inbox and match the last level in the ledger', () => {
    const problem = diagnosis(document, ledger, CLIENT_LEVEL)
    assert.isNull(problem, problem ?? '')
  })

  test('every write in the document is covered', () => {
    const covered = Object.keys(writeContracts(document).operations)
    const writes = Object.entries(document.paths)
      .flatMap(([path, item]) =>
        Object.keys(item)
          .filter((key) => HTTP_METHODS.has(key))
          .map((method) => `${method.toUpperCase()} ${path}`),
      )
      .filter((name) => !/^(?:GET|HEAD|OPTIONS) /.test(name))

    assert.isNotEmpty(covered)
    assert.sameMembers(covered, writes)
  })
})

const ref = (name: string) => ({ $ref: `#/components/schemas/${name}` })
const json = (schema: unknown) => ({ 'application/json': { schema } })

/** A document of its own, so no change to the real one can break a case below. */
function fixture() {
  return {
    paths: {
      '/items/{id}': {
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          { name: 'size', in: 'query', schema: { type: 'string' } },
        ],
        get: { responses: { 200: { content: json(ref('Item')) } } },
        post: {
          'x-intake-client': { timeoutMs: 5000 },
          parameters: [{ name: 'size', in: 'query', schema: { type: 'integer' } }],
          requestBody: { required: true, content: json(ref('ItemEdit')) },
          responses: {
            200: { content: json(ref('Item')) },
            409: { content: json(ref('ErrorDto')) },
          },
        },
      },
      '/items/{id}/file': {
        put: {
          requestBody: {
            required: true,
            content: { 'application/octet-stream': { schema: {}, 'x-intake-max-bytes': 10 } },
          },
          responses: { 201: { content: json(ref('Item')) } },
        },
      },
    },
    components: {
      schemas: {
        ItemEdit: {
          type: 'object',
          description: 'An edit.',
          required: ['title'],
          properties: {
            title: { type: 'string', maxLength: 9 },
            description: { type: 'string' },
          },
        } as Record<string, unknown>,
        Item: { type: 'object', properties: { parts: { type: 'array', items: ref('Part') } } },
        Part: { type: 'object', properties: { label: ref('Label') } },
        Label: { type: 'string', maxLength: 64 },
        ErrorDto: { type: 'object', required: ['code'] },
      },
    },
  }
}

type Fixture = ReturnType<typeof fixture>
type Change = (copy: Fixture) => void

const digestOf = (copy: Fixture) => writeContractDigest(copy as unknown as OpenApiDocument)

function digestAfter(change: Change): string {
  const copy = fixture()
  change(copy)
  return digestOf(copy)
}

const item = (copy: Fixture) => copy.paths['/items/{id}']
const file = (copy: Fixture) => copy.paths['/items/{id}/file']

describe('the write contract digest', () => {
  test('covers writes alone', () => {
    const { operations } = writeContracts(fixture() as unknown as OpenApiDocument)
    assert.sameMembers(Object.keys(operations), ['POST /items/{id}', 'PUT /items/{id}/file'])
  })

  const changes: [string, Change][] = [
    ['a request field', (copy) => (copy.components.schemas.ItemEdit.required = [])],
    [
      'a constraint on a field named title',
      (copy) =>
        (copy.components.schemas.ItemEdit.properties = {
          title: { type: 'string', maxLength: 10 },
          description: { type: 'string' },
        }),
    ],
    [
      'a removed field named description',
      (copy) =>
        (copy.components.schemas.ItemEdit.properties = {
          title: { type: 'string', maxLength: 9 },
        }),
    ],
    [
      'an optional field added to an answer',
      (copy) =>
        Object.assign(copy.components.schemas.Item.properties, { added: { type: 'string' } }),
    ],
    [
      'a success field reached through three references',
      (copy) => (copy.components.schemas.Label.maxLength = 65),
    ],
    ['a path parameter', (copy) => (item(copy).parameters[0].schema.type = 'integer')],
    ['an operation parameter', (copy) => (item(copy).post.parameters[0].schema.type = 'number')],
    ['whether a parameter is required', (copy) => (item(copy).parameters[0].required = false)],
    ['whether a body is required', (copy) => (item(copy).post.requestBody.required = false)],
    [
      'a media constraint',
      (copy) =>
        (file(copy).put.requestBody.content['application/octet-stream']['x-intake-max-bytes'] = 11),
    ],
    [
      'a success status',
      (copy) =>
        Object.assign(file(copy).put, { responses: { 202: file(copy).put.responses[201] } }),
    ],
    ['the shared error', (copy) => (copy.components.schemas.ErrorDto.required = [])],
    ['a removed write', (copy) => Reflect.deleteProperty(file(copy), 'put')],
    ['an added write', (copy) => Object.assign(item(copy), { delete: item(copy).post })],
  ]

  test.each(changes)('moves with %s', (_name, change) => {
    assert.notStrictEqual(digestAfter(change), digestOf(fixture()))
  })

  const unchanged: [string, Change][] = [
    [
      'annotations',
      (copy) => {
        const annotations = {
          description: 'Reworded.',
          title: 'Reworded',
          $comment: 'Reworded.',
          examples: [{}],
        }
        Object.assign(copy.components.schemas.ItemEdit, annotations)
        Object.assign(copy.components.schemas.Label, annotations)
        const { content } = item(copy).post.requestBody
        Object.assign(content['application/json'].schema as object, annotations)
        Object.assign(item(copy), { summary: 'Reworded.' })
        Object.assign(item(copy).parameters[0], { description: 'Reworded.' })
      },
    ],
    ['a deadline', (copy) => (item(copy).post['x-intake-client'].timeoutMs = 1)],
    ['a read', (copy) => Reflect.deleteProperty(item(copy), 'get')],
    [
      'a member of a path that only reads',
      (copy) => Object.assign(copy.paths, { '/reads': { get: item(copy).get, servers: [] } }),
    ],
    [
      'a path parameter the operation replaces',
      (copy) => (item(copy).parameters[1].schema.type = 'boolean'),
    ],
    [
      'a reference written out',
      (copy) =>
        Object.assign(copy.components.schemas.Part, {
          properties: { label: copy.components.schemas.Label },
        }),
    ],
    [
      'the order keys are written in',
      (copy) => (copy.components.schemas.Label = { maxLength: 64, type: 'string' }),
    ],
  ]

  test.each(unchanged)('stays with %s', (_name, change) => {
    assert.strictEqual(digestAfter(change), digestOf(fixture()))
  })

  const unknown: [string, Change][] = [
    ['path', (copy) => Object.assign(item(copy), { $ref: '#/components/pathItems/Item' })],
    ['operation', (copy) => Object.assign(item(copy).post, { security: [] })],
    [
      'parameter',
      (copy) =>
        Object.assign(item(copy).post, { parameters: [{ $ref: '#/components/parameters/Size' }] }),
    ],
    ['request body', (copy) => Object.assign(item(copy).post.requestBody, { $ref: '#/x' })],
    ['response', (copy) => Object.assign(item(copy).post.responses[200], { $ref: '#/x' })],
    [
      'media',
      (copy) =>
        Object.assign(item(copy).post.requestBody.content['application/json'], { encoding: {} }),
    ],
  ]

  test.each(unknown)('refuses a %s member it does not know', (kind, change) => {
    assert.throws(() => digestAfter(change), new RegExp(`A write's ${kind} has "`))
  })

  test('refuses a reference it cannot write out', () => {
    const { ItemEdit } = fixture().components.schemas
    assert.throws(
      () => digestAfter((copy) => (copy.components.schemas.ItemEdit = ref('Missing'))),
      /unsupported_schema_reference/,
    )
    assert.throws(
      () =>
        digestAfter(
          (copy) => (copy.components.schemas.ItemEdit = { $ref: '#/definitions/schema/Item' }),
        ),
      /unsupported_schema_reference/,
    )
    assert.throws(
      () =>
        digestAfter(
          (copy) => (copy.components.schemas.ItemEdit = { ...ref('Item'), maxProperties: 1 }),
        ),
      /unsupported_schema_reference/,
    )
    assert.throws(
      () =>
        digestAfter(
          (copy) => (copy.components.schemas.ItemEdit = { ...ItemEdit, unknown: ref('Label') }),
        ),
      /unresolved_schema_reference/,
    )
  })
})

describe('the ledger', () => {
  const hash = (letter: string) => letter.repeat(64)
  const entry = (level: number, letter: string): LedgerEntry => ({ level, digest: hash(letter) })
  const malformed = (value: object) => value as LedgerEntry

  test('accepts the last entry, whatever level it starts at and whether or not the digest moved', () => {
    assert.isNull(ledgerRepair([entry(7, 'a')], 7, hash('a')))
    assert.isNull(ledgerRepair([entry(7, 'a'), entry(8, 'b')], 8, hash('b')))
    assert.isNull(ledgerRepair([entry(7, 'a'), entry(8, 'a')], 8, hash('a')))
  })

  const repairs: [string, LedgerEntry[], number, string, number, LedgerEntry[]][] = [
    ['a changed write', [entry(7, 'a')], 7, 'b', 8, [entry(7, 'a'), entry(8, 'b')]],
    ['a raised level', [entry(7, 'a')], 8, 'b', 8, [entry(7, 'a'), entry(8, 'b')]],
    ['a level raised alone', [entry(7, 'a')], 8, 'a', 8, [entry(7, 'a'), entry(8, 'a')]],
    ['a level raised twice alone', [entry(7, 'a')], 9, 'a', 8, [entry(7, 'a'), entry(8, 'a')]],
    ['a level raised twice', [entry(7, 'a')], 9, 'b', 8, [entry(7, 'a'), entry(8, 'b')]],
    ['a level behind', [entry(7, 'a'), entry(8, 'b')], 7, 'b', 8, [entry(7, 'a'), entry(8, 'b')]],
    [
      'a level main took too, with both writes in the document',
      [entry(7, 'a'), entry(8, 'b'), entry(8, 'c')],
      8,
      'd',
      9,
      [entry(7, 'a'), entry(8, 'b'), entry(9, 'd')],
    ],
    ['a skipped level', [entry(7, 'a'), entry(9, 'b')], 9, 'b', 8, [entry(7, 'a'), entry(8, 'b')]],
    [
      'an entry with no digest under a good one',
      [entry(7, 'a'), malformed({ level: 8 }), entry(9, 'b')],
      9,
      'b',
      8,
      [entry(7, 'a'), entry(8, 'b')],
    ],
    [
      'an entry with a cut digest',
      [entry(7, 'a'), malformed({ level: 8, digest: 'b' })],
      8,
      'b',
      8,
      [entry(7, 'a'), entry(8, 'b')],
    ],
    ['a malformed first entry', [malformed({})], 7, 'a', 7, [entry(7, 'a')]],
    ['no entries', [], 7, 'a', 7, [entry(7, 'a')]],
  ]

  test.each(repairs)('%s is mended in one step', (_name, entries, level, letter, to, after) => {
    const digest = hash(letter)
    const repair = ledgerRepair(entries, level, digest)!
    assert.strictEqual(repair.level, to)
    assert.deepEqual(repair.entries, after)
    assert.isNull(ledgerRepair(repair.entries, repair.level, digest))

    const steps = repairSteps(repair, entries)
    assert.include(steps, '1. Bring this branch up to date with main.')
    assert.include(steps, `Set CLIENT_LEVEL in contracts/src/client-level.ts to ${to}.`)
    if (repair.entries !== entries) {
      assert.include(steps, `{ "level": ${to}, "digest": "${digest}" }`)
    }
  })

  test('a branch that changes its own unmerged level again keeps the level, before any other step', () => {
    const entries = [entry(7, 'a'), entry(8, 'b')]
    const repair = ledgerRepair(entries, 8, hash('c'))!
    const own = repair.unmerged!
    assert.deepEqual(own, { level: 8, entries: [entry(7, 'a'), entry(8, 'c')] })
    assert.isNull(ledgerRepair(own.entries, own.level, hash('c')))

    const steps = repairSteps(repair, entries).split('\n')
    assert.match(steps[2], /^2\. Only if main has no level 8 entry.* set CLIENT_LEVEL to 8,/)
    assert.include(steps[2], `with { "level": 8, "digest": "${hash('c')}" }, and stop here.`)
    assert.match(steps[3], /^3\. Set CLIENT_LEVEL .* to 9\.$/)
  })

  test('a level raised with nothing else changed is never told to go back', () => {
    const entries = [entry(7, 'a')]
    const repair = ledgerRepair(entries, 8, hash('a'))!
    assert.isNull(repair.unmerged)
    assert.notInclude(repairSteps(repair, entries), 'Only if')
  })

  test('the steps say whether to append the entry or replace what follows the good ones', () => {
    const steps = (entries: LedgerEntry[]) =>
      repairSteps(ledgerRepair(entries, 8, hash('d'))!, entries)
    const collided = [entry(7, 'a'), entry(8, 'b'), entry(8, 'c')]

    assert.include(steps([entry(7, 'a')]), `In ${LEDGER}, append { "level": 8`)
    assert.include(
      steps(collided),
      `In ${LEDGER}, replace every entry after the first level 8 with { "level": 9`,
    )
  })
})

describe('client-level diagnosis', () => {
  /** The fixture with the frozen inbox beside its other writes. */
  function withInbox(change?: (copy: OpenApiDocument) => void) {
    const copy = fixture() as unknown as OpenApiDocument
    copy.paths[INBOX] = {
      post: {
        requestBody: { required: true, content: json(frozenInbox.request) },
        responses: { 200: { content: json(frozenInbox.response) } },
      },
    }
    change?.(copy)
    return copy
  }
  const entries = [{ level: 7, digest: writeContractDigest(withInbox()) }]
  const changed = (change: (copy: OpenApiDocument) => void) =>
    diagnosis(withInbox(change), entries, 7)

  test('nothing changed needs nothing', () => {
    assert.isNull(diagnosis(withInbox(), entries, 7))
  })

  test.each(['request', 'response'] as const)(
    'a field added to the inbox %s is told to undo it, not to raise the level',
    (part) => {
      const problem = changed((copy) => {
        const media = inboxMedia(copy)[part]!
        const shape = media.schema as { properties: object }
        media.schema = { ...shape, properties: { ...shape.properties, added: { type: 'string' } } }
      })
      assert.include(problem, 'Undo the change')
      assert.notInclude(problem, 'append')
      assert.notInclude(problem, 'Set CLIENT_LEVEL')
    },
  )

  test('an inbox route that moved is told the same', () => {
    const problem = changed((copy) => delete copy.paths[INBOX])
    assert.include(problem, 'Undo the change')
  })

  test('another write that changed is told the ledger steps', () => {
    const problem = changed((copy) => delete copy.paths['/items/{id}/file'])
    assert.include(problem, 'append { "level": 8')
  })
})
