import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'

// Recorded replies from the local InvenTree 1.5.0 that the /4 executor and fake are built on.
// Each case is checked against the pinned API schema, and every way the server differs from
// the schema is listed here, so a re-recording that changes behaviour fails loudly.

interface RecordedCase {
  source: string
  name: string
  request: { method: string; path: string; token: 'reader' | 'writer'; body?: unknown }
  response: { status: number; body: unknown }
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

function loadCases(): RecordedCase[] {
  const names = readdirSync(FIXTURES)
    .filter((name) => name.endsWith('.json'))
    .sort()
  return names.map(
    (name) => JSON.parse(readFileSync(new URL(name, FIXTURES), 'utf8')) as RecordedCase,
  )
}

function caseNamed(cases: readonly RecordedCase[], name: string): RecordedCase {
  const found = cases.find((entry) => entry.name === name)
  assert.ok(found, `missing recorded case ${name}`)
  return found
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

function firstRow(body: unknown): Record<string, unknown> {
  assert.ok(Array.isArray(body), 'expected a list reply')
  assert.equal(body.length, 1)
  return body[0] as Record<string, unknown>
}

function objectBody(entry: RecordedCase): Record<string, unknown> {
  assert.equal(typeof entry.response.body, 'object')
  return entry.response.body as Record<string, unknown>
}

const cases = loadCases()

test('every recorded case names its source and keeps secrets and local origins out', () => {
  assert.ok(cases.length >= 30)
  for (const entry of cases) {
    assert.match(entry.source, /InvenTree 1\.5\.0 \(API 530/)
    const text = JSON.stringify(entry)
    assert.doesNotMatch(text, /127\.0\.0\.1|localhost:4320|Token [0-9a-f]/)
  }
})

test('recorded server is InvenTree 1.5.0 at API 530', () => {
  assert.deepEqual(caseNamed(cases, 'api_root').response.body, {
    server: 'InvenTree',
    version: '1.5.0',
    apiVersion: 530,
  })
})

test('each recorded request is a schema operation, and each success status is declared or a listed deviation', () => {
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
  const plain = firstRow(caseNamed(cases, 'stock_create_plain').response.body)
  assert.equal(plain.quantity, 7)
  const decimal = firstRow(caseNamed(cases, 'stock_create_decimal_quantity').response.body)
  assert.equal(decimal.quantity, 2.5)
  const withBarcode = firstRow(caseNamed(cases, 'stock_create_with_barcode').response.body)
  assert.equal(withBarcode.barcode_hash, '')
})

test('stock create sets tags with or without the tags query, and a read shows them only with it', () => {
  for (const name of ['stock_create_with_tags', 'stock_create_with_tags_query']) {
    assert.deepEqual(firstRow(caseNamed(cases, name).response.body).tags, ['NOS'])
  }
  assert.equal('tags' in objectBody(caseNamed(cases, 'stock_read')), false)
  assert.ok(Array.isArray(objectBody(caseNamed(cases, 'stock_read_tags')).tags))
})

test('a barcode scan proves absence only by 400 "No match found for barcode data"', () => {
  for (const name of [
    'barcode_scan_miss',
    'barcode_scan_miss_reader',
    'barcode_scan_after_unlink',
  ]) {
    const entry = caseNamed(cases, name)
    assert.equal(entry.response.status, 400)
    assert.equal(objectBody(entry).error, 'No match found for barcode data')
  }
  const hit = caseNamed(cases, 'barcode_scan_hit')
  const owner = objectBody(hit).stockitem as { pk: number }
  assert.equal(owner.pk, 5)
})

test('linking a linked key is refused, and linking a new key to a keyed item replaces its key', () => {
  for (const name of ['barcode_link_same_item_again', 'barcode_link_taken']) {
    const entry = caseNamed(cases, name)
    assert.equal(entry.response.status, 400)
    assert.equal(objectBody(entry).error, 'Barcode matches existing item')
  }
  const replaced = caseNamed(cases, 'barcode_link_item_already_has_barcode')
  assert.equal(replaced.response.status, 200)
  assert.equal(objectBody(replaced).success, 'Assigned barcode to stockitem instance')
})

test('stock attachments use model_type stockitem, refuse dotted names, and cap uploads at 10 MiB', () => {
  assert.equal(caseNamed(cases, 'stock_attachment_upload').response.status, 201)
  assert.deepEqual(objectBody(caseNamed(cases, 'dotted_model_type_attachment')), {
    model_type: ['"stock.stockitem" is not a valid choice.'],
  })
  assert.deepEqual(objectBody(caseNamed(cases, 'attachment_over_upload_limit')), {
    attachment: ['File size exceeds maximum upload limit of 10 MB'],
  })
})

test('a parameter reply names its model with the dotted label', () => {
  const created = objectBody(caseNamed(cases, 'parameter_create'))
  assert.equal(created.model_type, 'part.part')
})
