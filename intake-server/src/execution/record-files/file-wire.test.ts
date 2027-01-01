import { assert, describe, expect, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { formParts } from '#test/fixtures/mock-inventree/multipart.ts'
import { objectBody, recordingsOf } from '#test/support/inventree-recordings.ts'
import { attachmentOn, listedAs, recordFileMultipart, type RecordFileUpload } from './file-wire.ts'

const BYTES = Buffer.from('{"format":"bench-provenance/1"}')
const NAME = 'provenance-ab12cd34-0123456789ab.json'
const FILE: RecordFileUpload = {
  purpose: 'provenance',
  recordModel: 'supplierpart',
  recordPk: '9101',
  name: NAME,
  comment: 'Import provenance: Café shelf',
  fileDigest: sha256(BYTES),
}
const row = (fields: object = {}) => ({
  pk: 13001,
  model_type: 'supplierpart',
  model_id: 9101,
  attachment: `/media/attachments/supplierpart/9101/${NAME}`,
  ...fields,
})
const list = (...results: unknown[]) => Buffer.from(JSON.stringify({ count: 1, results }))

describe('file-wire', () => {
  test('an upload names the record, the comment and the file, and is the same every time', () => {
    const { body, contentType, digest } = recordFileMultipart(FILE, BYTES)

    const parts = formParts(body, contentType)
    assert.deepEqual(
      parts.map(({ name, bytes }) => [name, bytes.toString()]),
      [
        ['model_type', 'supplierpart'],
        ['model_id', '9101'],
        ['comment', FILE.comment],
        ['attachment', BYTES.toString()],
      ],
    )
    assert.deepInclude(parts[3], { filename: NAME, mediaType: 'application/json' })
    assert.strictEqual(recordFileMultipart(FILE, BYTES).digest, digest)
  })

  test('an attachment is on the record only with its model, ID and a file', () => {
    assert.deepEqual(attachmentOn(row(), FILE), { pk: '13001', path: row().attachment })
    for (const other of [
      { model_type: 'part' },
      { model_id: 9102 },
      { model_id: 'x' },
      { attachment: null },
      { attachment: '' },
      { pk: null },
    ]) {
      assert.isNull(attachmentOn(row(other), FILE), JSON.stringify(other))
    }
  })

  test('a listed file is ours by its name, or the name Django gives one that is taken', () => {
    const named = (name: string) =>
      row({ attachment: `/media/attachments/supplierpart/9101/${name}` })
    const { filename } = objectBody(
      recordingsOf('1.7.8').caseNamed('stock_attachment_upload_same_name'),
    )
    const suffix = /^evidence(.+)\.png$/.exec(filename as string)![1]
    const suffixed = named(NAME.replace('.json', `${suffix}.json`))
    const others = [
      named(NAME.replace('.json', '_aB3dE5.json')),
      named(NAME.replace('.json', 'x_aB3dE5g.json')),
      named('provenance-ab12cd34-0123456789ac.json'),
      named('datasheet.pdf'),
      null,
      'text',
    ]

    assert.deepEqual(
      listedAs(list(row(), suffixed, ...others), FILE).map(({ path }) => path),
      [row().attachment, suffixed.attachment],
    )
    expect(() => listedAs(Buffer.from('{}'), FILE)).toThrow('attachment_list_invalid')
  })
})
