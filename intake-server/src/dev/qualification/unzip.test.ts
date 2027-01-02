import { assert, describe, test } from 'vitest'
import { storedZip } from '#/execution/record-files/stored-zip.ts'
import { unzip } from './unzip.ts'

describe('unzip', () => {
  const zip = storedZip([
    { name: '001 Größe.jpg', bytes: Buffer.from('first') },
    { name: '002 empty', bytes: Buffer.alloc(0) },
  ])

  test('each file is read by its name', () => {
    assert.deepEqual(
      unzip(zip).map(({ name, bytes }) => [name, bytes.toString()]),
      [
        ['001 Größe.jpg', 'first'],
        ['002 empty', ''],
      ],
    )
  })

  test('one that is cut short, changed or no zip is refused', () => {
    const changed = Buffer.from(zip)
    const at = changed.indexOf('first')
    changed.write('worst', at)
    for (const damaged of [zip.subarray(0, -1), zip.subarray(1), changed, Buffer.from('PK')]) {
      assert.throws(() => unzip(damaged), 'zip_damaged')
    }
  })
})
