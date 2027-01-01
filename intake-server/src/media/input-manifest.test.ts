import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { sha256 } from '#/digest.ts'
import { mediaInputs, originalVersion, selected } from '#test/support/media-inputs.ts'
import { decodeMediaInputs } from './input-manifest.ts'

const LOT = testId('a', 1)
const photo = originalVersion(1)
const inputs = mediaInputs(LOT, [photo], [selected(1, LOT, photo)])

const decoded = (text: string) => decodeMediaInputs(Buffer.from(text), sha256(text))

describe('input-manifest', () => {
  test('a retained manifest gives back its scope, versions and selections', () => {
    const read = decodeMediaInputs(inputs.bytes, inputs.digest)

    assert.deepEqual(read, inputs)
    assert.deepEqual(read.subjectIds, [LOT])
    assert.deepEqual(read.versions, [photo])
    assert.deepEqual(read.attachments, [selected(1, LOT, photo)])
  })

  test('other bytes than the digest names are refused', () => {
    assert.throws(() => decodeMediaInputs(inputs.bytes, sha256('other')), 'retained_bytes_corrupt')
  })

  test('a manifest of another shape, or not in its one written form, is refused', () => {
    const text = inputs.bytes.toString('utf8')
    const { versions: _versions, ...short } = JSON.parse(text)

    assert.throws(() => decoded(JSON.stringify(short)))
    assert.throws(
      () => decoded(JSON.stringify(JSON.parse(text), null, 1)),
      'noncanonical_media_input_manifest',
    )
  })
})
