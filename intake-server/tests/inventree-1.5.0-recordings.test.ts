import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'

// Recorded replies from the local InvenTree 1.5.0 that the /4 executor and fake are built on.
// Each single request is checked to be a schema operation whose success status the schema
// declares, or a listed deviation; reply bodies are not validated against the schema. The
// facts later work depends on are pinned case by case below, so a re-recording that changes
// them fails.

interface RecordedStep {
  request: { method: string; path: string; token: 'reader' | 'writer' | 'invalid'; body?: unknown }
  response: { status: number; body: unknown }
}

interface RecordedCase extends RecordedStep {
  source: string
  name: string
}

interface RecordedSequence {
  source: string
  name: string
  steps: RecordedStep[]
}

const FIXTURES = new URL('./fixtures/inventree-1.5.0/', import.meta.url)
const SCHEMA_TEXT = readFileSync(new URL('../../docs/InvenTree API.yaml', import.meta.url), 'utf8')

/** Success statuses the server returns that the schema declares differently. */
const SUCCESS_DEVIATIONS: Record<string, { declared: string; reason: string }> = {
  barcode_link_free: { declared: '201', reason: 'the link view returns 200' },
  barcode_link_relink: { declared: '201', reason: 'the link view returns 200' },
  barcode_link_item_already_has_barcode: { declared: '201', reason: 'the link view returns 200' },
  barcode_unlink: { declared: '201', reason: 'the unlink view returns 200' },
  barcode_scan_hit: { declared: '201', reason: 'a scan match returns 200' },
}

/** Paths 1.5.0 does not serve, recorded to prove the route is absent. */
const ABSENT_ROUTES = new Set(['legacy_stock_attachment_route'])

/** The dev stack's API token shape (`tooling/inventree-dev`), a token header, or a local origin. */
const LEAK = /inv-[A-Za-z0-9]{20,}|Token |127\.0\.0\.1|localhost:\d+/

function loadFixtures(): unknown[] {
  const names = readdirSync(FIXTURES)
    .filter((name) => name.endsWith('.json'))
    .sort()
  return names.map((name) => JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8')) as unknown)
}

function isSequence(value: unknown): value is RecordedSequence {
  return typeof value === 'object' && value !== null && 'steps' in value
}

const fixtures = loadFixtures()
const cases = fixtures.filter((value): value is RecordedCase => !isSequence(value))
const sequences = fixtures.filter(isSequence)

function caseNamed(name: string): RecordedCase {
  const found = cases.find((entry) => entry.name === name)
  assert.ok(found, `missing recorded case ${name}`)
  return found
}

function sequenceNamed(name: string): RecordedSequence {
  const found = sequences.find((entry) => entry.name === name)
  assert.ok(found, `missing recorded sequence ${name}`)
  return found
}

function objectBody(step: RecordedStep): Record<string, unknown> {
  const body = step.response.body
  assert.ok(typeof body === 'object' && body !== null && !Array.isArray(body))
  return body as Record<string, unknown>
}

function firstRow(step: RecordedStep): Record<string, unknown> {
  const body = step.response.body
  assert.ok(Array.isArray(body), 'expected a list reply')
  assert.equal(body.length, 1)
  return body[0] as Record<string, unknown>
}

/** InvenTree stores a barcode as the MD5 of its data. */
function barcodeHash(data: string): string {
  return createHash('md5').update(data).digest('hex')
}

function assertMiss(step: RecordedStep): void {
  const body = objectBody(step)
  assert.equal(step.response.status, 400)
  assert.deepEqual(Object.keys(body).sort(), ['barcode_data', 'barcode_hash', 'error', 'plugin'])
  assert.equal(body.error, 'No match found for barcode data')
  assert.equal(body.plugin, 'None')
  assert.equal(body.barcode_hash, barcodeHash(String(body.barcode_data)))
}

/** The schema path for a recorded request: no query, numeric segments as `{id}`. */
function schemaPath(path: string): string {
  const withoutQuery = path.split('?')[0] ?? path
  return withoutQuery.replace(/\/\d+\//g, '/{id}/')
}

/**
 * Response codes the schema declares for one path and method, read by indentation: paths sit
 * at two spaces, methods at four, `responses:` at six and codes at eight.
 */
function declaredStatuses(path: string, method: string): string[] | undefined {
  const lines = SCHEMA_TEXT.split('\n')
  const pathStart = lines.indexOf(`  ${path}:`)
  if (pathStart === -1) {
    return undefined
  }
  const methodLine = `    ${method.toLowerCase()}:`
  let index = pathStart + 1
  while (index < lines.length && !/^ {2}\S/.test(lines[index] ?? '')) {
    if (lines[index] === methodLine) {
      return statusesFrom(lines, index + 1)
    }
    index += 1
  }
  return undefined
}

function statusesFrom(lines: readonly string[], start: number): string[] {
  const statuses: string[] = []
  let inResponses = false
  for (let index = start; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (/^ {0,4}\S/.test(line)) {
      break
    }
    if (line === '      responses:') {
      inResponses = true
      continue
    }
    const code = /^ {8}'(\d{3})':$/.exec(line)
    if (inResponses && code?.[1]) {
      statuses.push(code[1])
    }
  }
  return statuses
}

test('every fixture names its source and keeps tokens and local origins out', () => {
  assert.ok(cases.length >= 28)
  assert.ok(sequences.length >= 5)
  for (const entry of [...cases, ...sequences]) {
    assert.match(entry.source, /InvenTree 1\.5\.0 \(API 530/)
    assert.doesNotMatch(JSON.stringify(entry), LEAK, entry.name)
  }
})

test('the leak pattern catches a dev token, a token header and local origins', () => {
  for (const sample of [
    'inv-0123456789abcdefABCDEF0123-20261210',
    'Token abc',
    'http://127.0.0.1:4320/api/',
    'http://localhost:4320/',
  ]) {
    assert.match(sample, LEAK)
  }
})

test('recorded server is InvenTree 1.5.0 at API 530', () => {
  assert.deepEqual(caseNamed('api_root').response.body, {
    server: 'InvenTree',
    version: '1.5.0',
    apiVersion: 530,
  })
})

test('each single request is a schema operation, and each success status is declared or a listed deviation', () => {
  for (const entry of cases) {
    const declared = declaredStatuses(schemaPath(entry.request.path), entry.request.method)
    if (ABSENT_ROUTES.has(entry.name)) {
      assert.equal(declared, undefined, `${entry.name} should be absent from the schema`)
      assert.equal(entry.response.status, 404)
      continue
    }
    assert.ok(
      declared,
      `${entry.name}: ${entry.request.method} ${entry.request.path} is not in the schema`,
    )
    const status = String(entry.response.status)
    if (!status.startsWith('2')) {
      continue
    }
    const deviation = SUCCESS_DEVIATIONS[entry.name]
    if (deviation) {
      assert.ok(
        declared.includes(deviation.declared),
        `${entry.name}: schema no longer declares ${deviation.declared}`,
      )
      assert.ok(
        !declared.includes(status),
        `${entry.name}: deviation no longer needed (${deviation.reason})`,
      )
      continue
    }
    assert.ok(
      declared.includes(status),
      `${entry.name}: ${status} not declared (${declared.join(', ')})`,
    )
  }
})

test('stock create replies with a one-row list, a numeric quantity, and ignores a barcode in the body', () => {
  assert.equal(firstRow(caseNamed('stock_create_plain')).quantity, 7)
  assert.equal(firstRow(caseNamed('stock_create_decimal_quantity')).quantity, 2.5)
  assert.equal(firstRow(caseNamed('stock_create_with_barcode')).barcode_hash, '')
})

test('a stock create echoes tags it does not store; a PATCH stores them; a read shows them only with the tags query', () => {
  const tags = ['NOS', 'nsn:5961-00-123-4567']
  const [
    plainCreate,
    plainRead,
    queryCreate,
    queryRead,
    patch,
    patchRead,
    queryPatch,
    queryPatchRead,
  ] = sequenceNamed('sequence_stock_tag_writes').steps
  assert.ok(plainCreate && plainRead && queryCreate && queryRead)
  assert.ok(patch && patchRead && queryPatch && queryPatchRead)
  assert.deepEqual(firstRow(plainCreate).tags, tags)
  assert.deepEqual(objectBody(plainRead).tags, [])
  assert.deepEqual(firstRow(queryCreate).tags, tags)
  assert.deepEqual(objectBody(queryRead).tags, [])
  assert.deepEqual(objectBody(patchRead).tags, tags)
  assert.notEqual(objectBody(queryPatch).pk, objectBody(patch).pk)
  assert.deepEqual(objectBody(queryPatchRead).tags, tags)
  assert.equal('tags' in objectBody(caseNamed('stock_read')), false)
})

test('a Part create stores its tags', () => {
  const tags = ['NOS', 'nsn:5961-00-123-4567']
  const [create, read] = sequenceNamed('sequence_part_tag_writes').steps
  assert.ok(create && read)
  assert.deepEqual(objectBody(create).tags, tags)
  assert.deepEqual(objectBody(read).tags, tags)
})

test('a barcode miss is 400 with the exact error, plugin "None" and no model keys', () => {
  for (const name of [
    'barcode_scan_miss',
    'barcode_scan_miss_reader',
    'barcode_scan_after_unlink',
  ]) {
    assertMiss(caseNamed(name))
  }
})

test('a barcode hit is 200 from the built-in plugin, naming one stock item', () => {
  for (const entry of [
    caseNamed('barcode_scan_hit'),
    ...sequenceNamed('sequence_native_barcode_scan').steps,
  ]) {
    const body = objectBody(entry)
    assert.equal(entry.response.status, 200)
    assert.equal(body.plugin, 'InvenTreeBarcode')
    const owner = body.stockitem as { pk: unknown }
    assert.equal(typeof owner.pk, 'number')
  }
})

test('a linked key is refused with string-valued item details', () => {
  for (const name of ['barcode_link_same_item_again', 'barcode_link_taken']) {
    const entry = caseNamed(name)
    const body = objectBody(entry)
    assert.equal(entry.response.status, 400)
    assert.equal(body.error, 'Barcode matches existing item')
    assert.equal((body.stockitem as { pk: unknown }).pk, '5')
  }
})

test('linking a second key to a keyed item replaces its key', () => {
  const [before, linkA, afterA, linkB, afterB, scanA] = sequenceNamed(
    'sequence_link_replaces_key',
  ).steps
  assert.ok(before && linkA && afterA && linkB && afterB && scanA)
  const keyA = String((linkA.request.body as { barcode: string }).barcode)
  const keyB = String((linkB.request.body as { barcode: string }).barcode)
  assert.equal(objectBody(before).barcode_hash, '')
  assert.equal(objectBody(afterA).barcode_hash, barcodeHash(keyA))
  assert.equal(linkB.response.status, 200)
  assert.equal(objectBody(afterB).barcode_hash, barcodeHash(keyB))
  assertMiss(scanA)
})

test('scan history is off by default, so a scan stores nothing', () => {
  const [setting, before, scan, after] = sequenceNamed('sequence_barcode_history').steps
  assert.ok(setting && before && scan && after)
  assert.deepEqual(objectBody(setting), { key: 'BARCODE_STORE_RESULTS', value: false })
  assert.equal(scan.response.status, 400)
  assert.equal(objectBody(before).count, objectBody(after).count)
})

test('stock attachments use model_type stockitem, refuse dotted names, and cap uploads at 10 MiB', () => {
  const upload = caseNamed('stock_attachment_upload')
  assert.equal(upload.response.status, 201)
  assert.equal(objectBody(upload).model_type, 'stockitem')
  assert.deepEqual(objectBody(caseNamed('dotted_model_type_attachment')), {
    model_type: ['"stock.stockitem" is not a valid choice.'],
  })
  assert.deepEqual(objectBody(caseNamed('attachment_over_upload_limit')), {
    attachment: ['File size exceeds maximum upload limit of 10 MB'],
  })
})

test('an unknown token is refused with 401 on every identity read', () => {
  for (const step of sequenceNamed('sequence_invalid_token').steps) {
    assert.equal(step.response.status, 401)
    assert.deepEqual(step.response.body, { detail: 'Invalid token.' })
  }
})

test('a parameter reply names its model with the dotted label', () => {
  assert.equal(objectBody(caseNamed('parameter_create')).model_type, 'part.part')
})
