import { testId } from '@invimport/contracts/testing'
import { assert, describe, test } from 'vitest'
import { MEDIA_BATCH, mediaInputs, originalVersion } from '#test/support/media-inputs.ts'
import { mediaPinSet } from './command-inputs.service.ts'

describe('command-inputs.service', () => {
  test('a pin names each version, its bytes and the batch, ordered by version', () => {
    const [first, second] = [originalVersion(1), originalVersion(2)]
    const inputs = mediaInputs(testId('a', 1), [first, second])
    const pin = (version: typeof first) => ({
      version_id: version.versionId,
      blob_digest: version.digest,
      batch_id: MEDIA_BATCH,
    })

    const reversed = { ...inputs, versions: [second, first] }
    assert.deepEqual(mediaPinSet(reversed), [pin(first), pin(second)])
    // The inputs keep their own order.
    assert.deepEqual(reversed.versions, [second, first])
  })
})
