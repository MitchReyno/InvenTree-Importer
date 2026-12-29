import { assert, describe, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { type LedgerEntry, ledgerProblem } from '../tests/support/client-level-ledger.ts'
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

function inboxShapes(source: OpenApiDocument) {
  const { request, response } = inboxMedia(source)
  const { schemas } = source.components
  return {
    request: request && effectiveSchema(request.schema, schemas),
    response: response && effectiveSchema(response.schema, schemas),
  }
}

describe('client-level', () => {
  const procedure = 'See "Changing a browser write" in contracts/TESTING.md.'

  // A tab of any level can have its committed receipt replayed, so neither shape can move.
  test('the replayed inbox receipt keeps its frozen request and response', () => {
    const differs = `POST ${INBOX} differs from contracts/tests/fixtures/inbox-*.json.`
    assert.deepEqual(inboxShapes(document), frozenInbox, `${differs} ${procedure}`)
  })

  test('the ledger ends at the current level and the current write contracts', () => {
    const problem = ledgerProblem(ledger, CLIENT_LEVEL, writeContractDigest(document))
    assert.isNull(problem, `${problem}\n${procedure}`)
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
    assert.isNull(ledgerProblem([entry(7, 'a')], 7, hash('a')))
    assert.isNull(ledgerProblem([entry(7, 'a'), entry(8, 'b')], 8, hash('b')))
    assert.isNull(ledgerProblem([entry(7, 'a'), entry(8, 'a')], 8, hash('a')))
  })

  test.each<[string, LedgerEntry[], number, string]>([
    ['a changed write', [entry(7, 'a')], 7, 'b'],
    ['a raised level with no entry', [entry(7, 'a')], 8, 'a'],
    ['a level behind the ledger', [entry(7, 'a'), entry(8, 'b')], 7, 'b'],
    ['no entries', [], 7, 'a'],
  ])('refuses %s, with what it expected and found', (_name, entries, level, letter) => {
    const problem = ledgerProblem(entries, level, hash(letter))
    const last = entries.at(-1)
    assert.include(problem, `expected level ${last?.level}, digest ${last?.digest}`)
    assert.include(problem, `actual   level ${level}, digest ${hash(letter)}`)
  })

  test.each<[string, LedgerEntry[], number]>([
    ['a repeated level', [entry(7, 'a'), entry(8, 'b'), entry(8, 'c')], 3],
    ['a skipped level', [entry(7, 'a'), entry(9, 'c')], 2],
    ['an entry with no digest', [entry(7, 'a'), malformed({ level: 8 }), entry(9, 'c')], 2],
    ['a cut digest', [malformed({ level: 8, digest: 'c' })], 1],
    ['another field', [malformed({ ...entry(8, 'c'), note: 'x' })], 1],
  ])('refuses %s, naming the entry', (_name, entries, position) => {
    const { level } = entries.at(-1)!
    assert.include(ledgerProblem(entries, level, hash('c')), `entry ${position}: expected`)
  })
})

describe('the frozen inbox', () => {
  const inbox = () =>
    ({
      paths: {
        [INBOX]: {
          post: {
            requestBody: { required: true, content: json(frozenInbox.request) },
            responses: { 200: { content: json(frozenInbox.response) } },
          },
        },
      },
      components: { schemas: {} },
    }) as unknown as OpenApiDocument

  test('an unchanged request and response match', () => {
    assert.deepEqual(inboxShapes(inbox()), frozenInbox)
  })

  test.each(['request', 'response'] as const)('a field added to the %s differs', (part) => {
    const copy = inbox()
    const media = inboxMedia(copy)[part]!
    const shape = media.schema as { properties: object }
    media.schema = { ...shape, properties: { ...shape.properties, added: { type: 'string' } } }
    assert.notDeepEqual(inboxShapes(copy)[part], frozenInbox[part])
  })

  test('a route that moved differs', () => {
    const copy = inbox()
    delete copy.paths[INBOX]
    assert.notDeepEqual(inboxShapes(copy), frozenInbox)
  })
})
