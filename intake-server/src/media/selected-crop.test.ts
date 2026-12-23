import type { MediaSnapshotDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { croppedFrom, originalVersion } from '#test/support/media-inputs.ts'
import type { CurrentImage } from './image-selections/image-selections.service.ts'
import type { MediaInputVersion } from './inputs.service.ts'
import { croppedVersion } from './selected-crop.ts'

const LOT = 'lot'
const photo = originalVersion(1)
const crop = croppedFrom(photo, 2)

const shown = (version: MediaInputVersion, fields: object = {}) => ({
  id: version.versionId,
  kind: version.kind,
  digest: version.digest,
  byte_size: version.byteSize,
  media_type: version.mediaType,
  recipe: version.recipe,
  state: 'ready',
  ...fields,
})

function cropped(
  versions: object[] = [shown(photo), shown(crop)],
  { state = 'ready', lots = [LOT] }: { state?: CurrentImage['state']; lots?: string[] } = {},
) {
  const media = {
    evidence: [{ id: photo.evidenceId, label: 'Front', linked_subject_ids: lots, versions }],
  } as unknown as MediaSnapshotDto
  const image = { state, evidenceId: photo.evidenceId, derivationId: crop.versionId }
  return croppedVersion(media, image as CurrentImage, LOT)
}

describe('selected-crop', () => {
  test('a ready crop comes with its original', () => {
    assert.deepEqual(cropped(), { versions: [crop, photo] })
    // The selection can be read just before its decode result is.
    assert.deepEqual(cropped(undefined, { state: null }), { versions: [crop, photo] })
  })

  test('a crop that failed is not waited for', () => {
    for (const state of ['malformed', 'interrupted', 'queued'] as const) {
      assert.deepEqual(cropped(undefined, { state }), { problem: 'failed' }, state)
    }
  })

  test('a crop or original not ready yet is', () => {
    for (const versions of [
      [],
      [shown(photo)],
      [shown(crop)],
      [shown(photo), shown(crop, { state: 'queued' })],
      [shown(photo, { state: 'queued' }), shown(crop)],
      [shown(photo, { kind: 'derived' }), shown(crop)],
    ]) {
      assert.deepEqual(cropped(versions), { problem: 'not_ready' })
    }
  })

  test("a photo that is no longer the lot's is named", () => {
    assert.deepEqual(cropped(undefined, { lots: ['other'] }), {
      problem: 'outside_lot',
      label: 'Front',
    })
  })
})
