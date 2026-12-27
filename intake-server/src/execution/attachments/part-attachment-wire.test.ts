import { useSystemClock } from '#test/support/clocks.ts'
import { assert, test, describe } from 'vitest'
import { createHash } from 'node:crypto'
import {
  attachmentDifferences,
  partAttachmentMultipart,
  partAttachmentMetadata,
  samePartAttachmentBytes,
} from '#/execution/attachments/part-attachment-wire.ts'
import { qualifiedAttachmentPath } from '#/inventory/transport.ts'

useSystemClock()

describe('part-attachment-wire', () => {
  const bytes = Buffer.from('literal approved documentary bytes Ω')
  const wire = {
    artifactKey: '10000000-0000-4000-8000-000000000001',
    partPk: '9007199254740993',
    version: {
      versionId: '20000000-0000-4000-8000-000000000002',
      evidenceId: '30000000-0000-4000-8000-000000000003',
      blobDigest: createHash('sha256').update(bytes).digest('hex'),
      byteSize: String(bytes.length),
      mediaType: 'application/pdf' as const,
      kind: 'original' as const,
      originalVersionId: '20000000-0000-4000-8000-000000000002',
      originalDigest: createHash('sha256').update(bytes).digest('hex'),
      recipeDigest: null,
    },
  }

  test('generic multipart binds exact approved bytes, Part content type, destination and documentary marker', () => {
    const first = partAttachmentMultipart(wire, bytes)
    const second = partAttachmentMultipart(wire, bytes)
    assert.strictEqual(first.body.toString('hex'), second.body.toString('hex'))
    assert.strictEqual(first.digest, createHash('sha256').update(first.body).digest('hex'))
    assert.match(first.body.toString('utf8'), /name="model_type"\r\n\r\npart\r\n/)
    assert.match(first.body.toString('utf8'), /name="model_id"\r\n\r\n9007199254740993\r\n/)
    assert.match(
      first.body.toString('utf8'),
      /name="attachment"; filename="bench-10000000-0000-4000-8000-000000000001.pdf"/,
    )
    assert.strictEqual(first.body.indexOf(bytes) > 0, true)
    assert.throws(() => partAttachmentMultipart(wire, Buffer.from('changed')))
  })

  test('an attachment’s differences name each field, and one on another record its owner', () => {
    const row = {
      model_type: 'part',
      model_id: wire.partPk,
      filename: 'bench-10000000-0000-4000-8000-000000000001.pdf',
      comment: 'Bench Intake artifact 10000000-0000-4000-8000-000000000001',
      file_size: bytes.length,
    }
    const differing = (changes: object) => attachmentDifferences({ ...row, ...changes }, wire)

    assert.deepEqual(differing({}), [])
    assert.deepEqual(differing({ model_id: '17' }), ['model_id'])
    assert.deepEqual(differing({ model_id: null, model_type: 'stockitem' }), [
      'model_type',
      'model_id',
    ])
    assert.deepEqual(differing({ file_size: 1, filename: 'a.pdf', comment: '' }), [
      'file_size',
      'filename',
      'comment',
    ])
  })

  test('a file whose name was taken is known by the suffix InvenTree gives it, and no other', () => {
    const name = 'bench-10000000-0000-4000-8000-000000000001'
    const named = (filename: unknown) =>
      attachmentDifferences({ filename }, wire).includes('filename')
    assert.isFalse(named(`${name}_aB3xY9z.pdf`))
    for (const other of [
      `${name}_aB3xY9.pdf`,
      `${name}_aB3xY9z.png`,
      `${name}_aB3xY9z_aB3xY9z.pdf`,
      `${name}-aB3xY9z.pdf`,
      `x${name}.pdf`,
      undefined,
    ]) {
      assert.isTrue(named(other), String(other))
    }
  })

  test('known metadata requires PK/model/Part/artifact/size and exact downloaded bytes', () => {
    const value = {
      pk: '17',
      model_type: 'part',
      model_id: wire.partPk,
      filename: 'bench-10000000-0000-4000-8000-000000000001.pdf',
      comment: 'Bench Intake artifact 10000000-0000-4000-8000-000000000001',
      file_size: bytes.length,
      attachment: '/media/attachments/17.pdf',
    }
    assert.strictEqual(
      partAttachmentMetadata(Buffer.from(JSON.stringify(value)), '17', wire).partPk,
      wire.partPk,
    )
    for (const changed of [
      { model_id: '93' },
      { model_type: 'stock.stockitem' },
      { pk: '18' },
      { file_size: 1 },
      { comment: 'matching filename only' },
    ]) {
      assert.throws(() =>
        partAttachmentMetadata(Buffer.from(JSON.stringify({ ...value, ...changed })), '17', wire),
      )
    }
    assert.strictEqual(samePartAttachmentBytes(bytes, wire), true)
    assert.strictEqual(samePartAttachmentBytes(Buffer.from('changed'), wire), false)
  })

  test('only normalized same-origin qualified media paths pass; redirects/external/token/traversal spellings cannot be requested', () => {
    const origin = new URL('http://127.0.0.1:12345')
    assert.strictEqual(
      qualifiedAttachmentPath('/media/attachments/17.pdf', origin),
      '/media/attachments/17.pdf',
    )
    assert.strictEqual(
      qualifiedAttachmentPath('http://127.0.0.1:12345/media/attachments/17.pdf', origin),
      '/media/attachments/17.pdf',
    )
    for (const path of [
      'https://outside.invalid/media/attachments/17.pdf',
      '//outside.invalid/media/attachments/17.pdf',
      '/media/attachments/../private',
      '/media/attachments/%2e%2e/private',
      '/media/attachments/17.pdf?token=secret',
      '/api/part/93/',
      '/media/attachments/17.pdf#fragment',
      'http://user:password@127.0.0.1:12345/media/attachments/17.pdf',
      '/media/attachments\\private',
    ]) {
      assert.throws(() => qualifiedAttachmentPath(path, origin), undefined, undefined, path)
    }
  })
})
