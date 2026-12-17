import { useSystemClock } from '#test/support/clocks.ts'
import { assert } from '@invimport/test-kit/assert'
import { test, describe } from 'vitest'
import { randomUUID } from 'node:crypto'
import { requireBoundedClosure } from '#/review/media-material.service.ts'
import type { MediaInputs, MediaInputVersion } from '#/media/inputs.service.ts'

useSystemClock()

describe('record-media-closure', () => {
  function version(byteSize = '10'): MediaInputVersion {
    return {
      versionId: randomUUID(),
      evidenceId: randomUUID(),
      kind: 'original',
      digest: 'a'.repeat(64),
      byteSize,
      mediaType: 'image/png',
      recipe: null,
    }
  }

  function inputs(versions: MediaInputVersion[]): Map<string, MediaInputs> {
    return new Map([[randomUUID(), { versions } as unknown as MediaInputs]])
  }

  test('a new supplier logo counts toward the 64-version and 256 MiB approved closure', () => {
    const linked = Array.from({ length: 64 }, () => version())
    assert.strictEqual(requireBoundedClosure(inputs(linked)), true)
    assert.strictEqual(
      requireBoundedClosure(inputs(linked), [version()]),
      false,
      'one more version',
    )
    assert.strictEqual(
      requireBoundedClosure(inputs(linked), [linked[0]]),
      true,
      'shared logo counts once',
    )
    const large = [version(String(256 * 1024 * 1024 - 10))]
    assert.strictEqual(requireBoundedClosure(inputs(large), [version('10')]), true)
    assert.strictEqual(
      requireBoundedClosure(inputs(large), [version('11')]),
      false,
      'byte boundary',
    )
  })
})
