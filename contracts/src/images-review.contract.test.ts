import { assert, describe, test } from 'vitest'
import { IMAGES_PROPOSAL_MAX_CROPS, type ProcessingImagesProposalDto } from './images-review.ts'
import { conforms } from './index.ts'
import { MEDIA_STOCK_IMAGES_MAX } from './media.ts'
import { TEST_IDS, testId } from './testing/ids.ts'

const { attempt, evidence, job, lot, version } = TEST_IDS
const RECIPE: ProcessingImagesProposalDto['crops'][number]['recipe'] = {
  version: 'bench-intake-view/2',
  source_version_id: version,
  source_digest: 'a'.repeat(64),
  page: 1,
  page_width: 4000,
  page_height: 3000,
  view: {
    region: { x: 0, y: 0, width: 4000, height: 3000 },
    quarter_turns: 0,
    straighten_millidegrees: 0,
  },
  light: {
    white_balance: false,
    contrast_clip_permille: null,
    gamma_thousandths: null,
    sharpen: false,
  },
}
const PROPOSAL: ProcessingImagesProposalDto = {
  proposal_id: testId('4', 1),
  job_id: job,
  attempt_id: attempt,
  lot_id: lot,
  summary: 'The packet and its label',
  created_at: '2026-11-24T00:00:00.000Z',
  stale: false,
  crops: [
    {
      index: 1,
      role: 'part_image',
      recipe: RECIPE,
      flags: [],
      state: 'ready',
      evidence_id: evidence,
      evidence_label: 'Photo 1',
      document: false,
      sizes: [{ size: 'view', width: 1024, height: 768 }],
    },
  ],
}
const many = <T>(count: number, item: T) => Array.from({ length: count }, () => item)

describe('images-review', () => {
  test('a proposal carries one to ten crops, each in a role and a state', () => {
    const [crop] = PROPOSAL.crops
    const crops = (value: object[]) =>
      conforms('ProcessingImagesProposal', { ...PROPOSAL, crops: value })

    assert.isTrue(crops([crop]))
    assert.isFalse(crops([]))
    assert.isTrue(crops(many(IMAGES_PROPOSAL_MAX_CROPS, crop)))
    assert.isFalse(crops(many(IMAGES_PROPOSAL_MAX_CROPS + 1, crop)))
    assert.isTrue(crops([{ ...crop, index: 10, role: 'extra', state: 'removed' }]))
    assert.isFalse(crops([{ ...crop, index: 0 }]))
    assert.isFalse(crops([{ ...crop, index: 11 }]))
    assert.isFalse(crops([{ ...crop, role: 'datasheet' }]))
    assert.isFalse(crops([{ ...crop, state: 'queued' }]))
  })

  test('a proposal names its attempt', () => {
    const { attempt_id: _attempt, ...unnamed } = PROPOSAL

    assert.isFalse(conforms('ProcessingImagesProposal', unnamed))
  })

  test('a selection has one Part image and its stock images, or none once cleared', () => {
    const image = { version_id: version, recipe: RECIPE, state: 'queued' }
    const selection = (part_image: unknown, stock_images: unknown[]) =>
      conforms('ProcessingImageSelection', { lot_id: lot, revision: '1', part_image, stock_images })

    assert.isTrue(selection(null, []))
    assert.isTrue(selection(image, many(MEDIA_STOCK_IMAGES_MAX, image)))
    assert.isFalse(selection(image, many(MEDIA_STOCK_IMAGES_MAX + 1, image)))
    assert.isFalse(selection({ ...image, state: 'preparing' }, []))
  })

  test('a review is read at one media revision', () => {
    const review = { media_revision: '3', proposals: [PROPOSAL], selections: [] }

    assert.isTrue(conforms('ProcessingImagesReview', review))
    assert.isFalse(conforms('ProcessingImagesReview', { ...review, media_revision: '0' }))
  })
})
