import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import {
  caseNamed,
  cases,
  declaredStatuses,
  firstRow,
  objectBody,
  schemaPath,
  sequenceNamed,
  sequences,
  type RecordedStep,
} from '../../../support/inventree-recordings.ts'

// Recorded replies from the local InvenTree 1.5.0 that the /4 executor and fake are built on.
// Each single request in the folder is checked to be a schema operation whose success status the
// schema declares, or a listed deviation; reply bodies are not validated against the schema. The
// facts later work depends on are pinned case by case below, so a re-recording that changes
// them fails. The /5 facts are pinned in inventree-1.5.0-parity-recordings.test.ts.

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
