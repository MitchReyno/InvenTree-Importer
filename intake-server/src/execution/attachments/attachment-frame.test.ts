import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import type { AttachmentWire } from '#/inventory/transport.ts'
import { ATTACHMENT_HEADER_BYTES, verifiedAttachmentFrame } from './attachment-frame.ts'

const file = Buffer.from('attachment\nbytes')
const expected: AttachmentWire = {
  artifactKey: testId('a', 1),
  stockPk: '5',
  digest: sha256(file).toString('hex'),
  byteSize: String(file.length),
  mediaType: 'image/png',
}
const receipt = {
  capability: 'owned-fake-media/1',
  artifact: expected.artifactKey,
  stock: '5',
  sha256: expected.digest,
  byte_size: expected.byteSize,
  media_type: 'image/png',
  pk: '9',
}

const frame = (header: object, bytes = file) =>
  Buffer.concat([Buffer.from(`${JSON.stringify(header)}\n`), bytes])

describe('attachment-frame', () => {
  test("a reply's receipt and bytes are verified together", () => {
    const verified = verifiedAttachmentFrame(frame(receipt), expected, '9')

    assert.deepEqual(verified.receipt, receipt as typeof verified.receipt)
    assert.strictEqual(verified.digest.toString('hex'), expected.digest)
  })

  test('a reply for another attachment, item or file is refused', () => {
    const { pk: _pk, ...unattached } = receipt
    for (const header of [
      { ...receipt, pk: '10' },
      { ...receipt, stock: '6' },
      { ...receipt, artifact: testId('a', 2) },
      { ...receipt, sha256: 'f'.repeat(64) },
      { ...receipt, media_type: 'image/jpeg' },
      { ...unattached, effect: 'none', reason: 'refused' },
    ]) {
      assert.throws(
        () => verifiedAttachmentFrame(frame(header), expected, '9'),
        'attachment_domain_changed',
        JSON.stringify(header),
      )
    }
  })

  test('bytes that differ from the approved file are refused, whatever the receipt says', () => {
    const changed = Buffer.from(file)
    changed[0]! ^= 1

    assert.throws(
      () => verifiedAttachmentFrame(frame(receipt, changed), expected, '9'),
      'attachment_content_changed',
    )
    assert.throws(
      () => verifiedAttachmentFrame(frame(receipt, file.subarray(1)), expected, '9'),
      'attachment_content_size_changed',
    )
  })

  test('a reply with no header, or one past its limit, is refused', () => {
    const long = Buffer.concat([Buffer.alloc(ATTACHMENT_HEADER_BYTES + 1, 32), Buffer.from('\n')])
    for (const bytes of [Buffer.from('no newline'), long]) {
      assert.throws(() => verifiedAttachmentFrame(bytes, expected, '9'), 'invalid_attachment_frame')
    }
  })
})
