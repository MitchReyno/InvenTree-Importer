import { crc32 } from 'node:zlib'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { storedZip, storedZipSize } from './stored-zip.ts'

const FILES = [
  { name: '001 Größe.jpg', bytes: Buffer.from('first') },
  { name: '002 empty', bytes: Buffer.alloc(0) },
]

/** Reads a zip as an unzip tool does: from its end, through its directory, to each file. */
function unzip(zip: Buffer) {
  const end = zip.length - 22
  assert.strictEqual(zip.readUInt32LE(end), 0x06054b50)
  let at = zip.readUInt32LE(end + 16)
  assert.strictEqual(
    at + zip.readUInt32LE(end + 12),
    end,
    'the directory ends where the end begins',
  )
  return Array.from({ length: zip.readUInt16LE(end + 10) }, () => {
    assert.strictEqual(zip.readUInt32LE(at), 0x02014b50)
    const local = zip.readUInt32LE(at + 42)
    const nameEnd = at + 46 + zip.readUInt16LE(at + 28)
    const name = zip.subarray(at + 46, nameEnd)
    assert.strictEqual(zip.readUInt32LE(local), 0x04034b50)
    // The two headers agree on everything they both hold.
    assert.deepEqual(zip.subarray(local + 4, local + 30), zip.subarray(at + 6, at + 32))
    assert.deepEqual(zip.subarray(local + 30, local + 30 + name.length), name)
    const start = local + 30 + name.length
    const bytes = zip.subarray(start, start + zip.readUInt32LE(at + 24))
    assert.strictEqual(zip.readUInt32LE(at + 16), crc32(bytes))
    const [flags, method, date] = [8, 10, 14].map((offset) => zip.readUInt16LE(at + offset))
    at = nameEnd
    return { name: name.toString('utf8'), bytes: Buffer.from(bytes), flags, method, date }
  })
}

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
