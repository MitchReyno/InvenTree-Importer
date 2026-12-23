import type { CaptureSnapshotDto, MediaEvidenceDto, MediaSnapshotDto } from '@invimport/contracts'
import { assert, describe, expect, test } from 'vitest'
import { requireActiveLot, reservedVersionCount } from './edit-checks.ts'

type Derivation = Pick<
  MediaSnapshotDto['derivations'][number],
  'evidence_id' | 'state' | 'version_id'
>

const count = (...derivations: Partial<Derivation>[]) =>
  reservedVersionCount(
    { id: 'photo', versions: [{ id: 'original' }, { id: 'crop' }] } as MediaEvidenceDto,
    {
      derivations: derivations.map((item) => ({
        evidence_id: 'photo',
        state: 'queued',
        version_id: null,
        ...item,
      })),
    } as MediaSnapshotDto,
  )

describe('edit-checks', () => {
  test('a crop holds one slot, waiting or published, and gives it back only by failing', () => {
    assert.strictEqual(count(), 2)
    assert.strictEqual(count({ state: 'queued' }, { state: 'queued' }), 4)
    assert.strictEqual(count({ state: 'ready', version_id: 'crop' }), 2)
    // Published, but not in this evidence's versions yet.
    assert.strictEqual(count({ state: 'ready', version_id: 'later' }), 3)
    assert.strictEqual(count({ evidence_id: 'other' }), 2)
    for (const state of [
      'unsupported',
      'encrypted',
      'malformed',
      'limit_exceeded',
      'interrupted',
    ] as const) {
      assert.strictEqual(count({ state }), 2, state)
    }
  })

  test('a retired lot is refused, and a subject that is no lot is not', () => {
    const capture = {
      lots: [{ id: 'active' }, { id: 'retired', retired: true }],
    } as CaptureSnapshotDto

    requireActiveLot(capture, 'active')
    requireActiveLot(capture, 'part')
    expect(() => requireActiveLot(capture, 'retired')).toThrow(
      expect.objectContaining({ code: 'lot_retired', statusCode: 409 }),
    )
  })
})
