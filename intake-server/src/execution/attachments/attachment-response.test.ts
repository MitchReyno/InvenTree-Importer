import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import type { AttachmentWire } from '#/inventory/transport.ts'
import { attachmentReceipt, receiptMatches } from './attachment-response.ts'

const receipt = {
  capability: 'owned-fake-media/1' as const,
  artifact: testId('a', 1),
  stock: '5',
  sha256: 'a'.repeat(64),
  byte_size: '10',
  media_type: 'image/png' as const,
}
const wire: AttachmentWire = {
  artifactKey: receipt.artifact,
  stockPk: '5',
  digest: receipt.sha256,
  byteSize: '10',
  mediaType: 'image/png',
}
const parse = (value: unknown) => attachmentReceipt(Buffer.from(JSON.stringify(value)))

describe('attachment-response', () => {
  test('a receipt names the attachment made, or says why none was', () => {
    const refused = { ...receipt, effect: 'none' as const, reason: 'missing stock' }

    assert.deepEqual(parse({ ...receipt, pk: '9' }), { ...receipt, pk: '9' })
    assert.deepEqual(parse(refused), refused)
  })

  test('a receipt that says both, neither or names an impossible PK is refused', () => {
    for (const value of [
      receipt,
      { ...receipt, pk: '9', effect: 'none', reason: 'x' },
      { ...receipt, pk: '9223372036854775808' },
      { ...receipt, pk: '9', stock: '9223372036854775808' },
      { ...receipt, pk: 9 },
    ]) {
      assert.throws(() => parse(value), undefined, undefined, JSON.stringify(value))
    }
    assert.throws(() => attachmentReceipt(Buffer.from([0xff])))
  })

  test('a receipt matches only when every part of what was sent does', () => {
    const made = { ...receipt, pk: '9' }

    assert.isTrue(receiptMatches(made, wire))
    for (const change of [
      { artifactKey: testId('a', 2) },
      { stockPk: '6' },
      { digest: 'b'.repeat(64) },
      { byteSize: '11' },
      { mediaType: 'image/jpeg' as const },
    ]) {
      assert.isFalse(receiptMatches(made, { ...wire, ...change }), JSON.stringify(change))
    }
  })
})
