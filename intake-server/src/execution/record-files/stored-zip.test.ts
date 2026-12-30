import { assert, describe, test } from 'vitest'
import { unzip } from '#/dev/qualification/unzip.ts'
import { sha256 } from '#/digest.ts'
import { storedZip, storedZipSize } from './stored-zip.ts'

const FILES = [
  { name: '001 Größe.jpg', bytes: Buffer.from('first') },
  { name: '002 empty', bytes: Buffer.alloc(0) },
]

describe('stored-zip', () => {
  test('a zip holds each file whole, in order, uncompressed and dated the same day', () => {
    const fixed = { flags: 0x0800, method: 0, date: 0x0021 }

    assert.deepEqual(
      unzip(storedZip(FILES)),
      FILES.map((file) => ({ ...file, ...fixed })),
    )
    assert.deepEqual(unzip(storedZip([])), [])
  })

  test('its size is known from its files’ sizes', () => {
    const sizes = FILES.map(({ name, bytes }) => ({ name, size: bytes.length }))

    assert.strictEqual(storedZipSize(sizes), storedZip(FILES).length)
    assert.strictEqual(storedZipSize([]), storedZip([]).length)
  })

  test('the same files give these bytes, whenever and wherever it is made', () => {
    assert.strictEqual(
      sha256(storedZip(FILES)).toString('hex'),
      '4108a0bd97f2d5a40eb890006931625643bb5cf3d3eb05976e42485c86cbd2ba',
    )
  })
})
