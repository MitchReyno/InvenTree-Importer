import type { MediaLitViewRecipeDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import type { ProcessingConfig } from './attempts/attempts.service.ts'
import { readImagesReview } from './images-review.service.ts'
import { sealed, type CropRow } from './model.ts'

const [BATCH, LOT, JOB] = [testId('b', 1), testId('a', 1), testId('2', 1)]
const [NEWER, OLDER] = [testId('6', 2), testId('6', 1)]
const EVIDENCE = testId('d', 1)
const SOURCE = {
  kind: 'media_version',
  evidence_id: EVIDENCE,
  version_id: testId('c', 1),
  sha256: 'b'.repeat(64),
}
const config = {
  actorId: testId('9', 1),
  targetId: testId('9', 2),
  targetContextId: testId('9', 3),
} as ProcessingConfig

/** Each crop is of its own region, as one recipe has one rendering. */
const recipe = (index: number): MediaLitViewRecipeDto => ({
  version: 'bench-intake-view/2',
  source_version_id: SOURCE.version_id,
  source_digest: SOURCE.sha256,
  page: 1,
  page_width: 640,
  page_height: 480,
  view: {
    region: { x: index * 10, y: 0, width: 320, height: 240 },
    quarter_turns: 0,
    straighten_millidegrees: 0,
  },
  light: {
    white_balance: false,
    contrast_clip_permille: null,
    gamma_thousandths: null,
    sharpen: false,
  },
})
const ROLES = ['part_image', 'stock_image', 'extra'] as const

/** An Images output of three crops, as its session published it. */
function published(id: string, value: object = {}) {
  const { bytes, digest } = sealed({
    schema_version: 'images/1',
    subject_id: LOT,
    summary: 'Cropped the reel.',
    sources: [SOURCE],
    relies_on: { fields: ['images'], sources: [SOURCE] },
    images: ROLES.map((role, index) => ({
      role,
      recipe: recipe(index),
      ...(role === 'extra' ? { flags: ['Glare on the label.'] } : {}),
    })),
    ...value,
  })
  return {
    id,
    job_id: JOB,
    attempt_id: testId('a', 1),
    value_bytes: bytes,
    value_digest: digest,
    created_at: new Date('2026-01-01T00:00:00.000Z'),
  }
}
const crop = (
  proposal_id: string,
  image_index: number,
  change: Partial<CropRow> = {},
): CropRow => ({
  proposal_id,
  image_index,
  render_state: 'ready',
  removed: false,
  document: false,
  evidence_id: EVIDENCE,
  label: 'Photo 1',
  ...change,
})
const crops = (id: string, ...changes: Partial<CropRow>[]) =>
  ROLES.map((_, index) => crop(id, index + 1, changes[index]))

async function review({
  proposals = [published(NEWER)],
  held = crops(NEWER),
  scoped = true,
  revision = [{ revision: '4' }],
}: {
  proposals?: object[]
  held?: CropRow[]
  scoped?: boolean
  revision?: object[]
} = {}) {
  const { pool, queries } = fakePool([
    { match: /^(BEGIN|COMMIT|ROLLBACK|SET )/, reply: () => [] },
    // `selectScopedBatchRow`
    { match: 'SELECT 1 FROM public.capture_batch', reply: () => (scoped ? [{}] : []) },
    // `selectImagesProposals` and `selectBatchProposalImages`
    { match: 'SELECT p.id, j.id AS job_id, p.attempt_id, p.value_bytes', reply: () => proposals },
    { match: 'SELECT i.proposal_id, i.image_index', reply: () => held },
    // `selectProposalCurrentnessFacts`: the older output was superseded
    {
      match: 'SELECT p.id, s.reason AS stale',
      reply: ([, ids]) =>
        (ids as string[]).map((id) => ({
          id,
          stale: id === OLDER ? 'source_superseded' : null,
          provisional_question_ids: [],
        })),
    },
    // `selectFailingProposals` and `movedOnMatch`: every basis holds
    { match: /\$1::uuid.*\$2::uuid\[\]/s, reply: () => [] },
    { match: 'processing_proposal_match', reply: () => [] },
    { match: 'SELECT revision::text FROM public.media_batch', reply: () => revision },
    { match: 'FROM public.media_image_selection s', reply: () => [] },
  ])
  return { result: await readImagesReview(pool, config, BATCH), queries }
}

describe('images-review.service', () => {
  test('each output has its crops in order, with their flags and whether it is stale', async () => {
    const { result, queries } = await review({
      proposals: [published(NEWER), published(OLDER)],
      held: [...crops(OLDER), ...crops(NEWER).reverse()],
    })

    assert.deepEqual(
      result.proposals.map(({ proposal_id, stale }) => [proposal_id, stale]),
      [
        [NEWER, false],
        [OLDER, true],
      ],
    )
    const [newest] = result.proposals
    assert.deepInclude(newest, {
      job_id: JOB,
      attempt_id: testId('a', 1),
      lot_id: LOT,
      created_at: '2026-01-01T00:00:00.000Z',
    })
    assert.deepEqual(
      newest!.crops.map(({ index, role, flags }) => [index, role, flags]),
      [
        [1, 'part_image', []],
        [2, 'stock_image', []],
        [3, 'extra', ['Glare on the label.']],
      ],
    )
    assert.strictEqual(result.media_revision, '4')
    assert.include(queries[1]!.text, 'REPEATABLE READ READ ONLY')
  })

  test('a crop reads removed first, then as its rendering stands', async () => {
    const states = async (...changes: Partial<CropRow>[]) => {
      const { result } = await review({ held: crops(NEWER, ...changes) })
      return result.proposals[0]!.crops.map(({ state }) => state)
    }

    assert.deepEqual(await states({ removed: true }, { render_state: 'queued' }), [
      'removed',
      'preparing',
      'ready',
    ])
    assert.deepEqual(await states({ render_state: 'failed' }, { render_state: null }), [
      'failed',
      'failed',
      'ready',
    ])
  })

  test('a batch with no media is at its first revision', async () => {
    const { result } = await review({ proposals: [], held: [], revision: [] })

    assert.deepEqual(result, { media_revision: '1', proposals: [], selections: [] })
  })

  test('a batch out of scope, or an output its crops do not match, is refused', async () => {
    await expect(review({ scoped: false })).rejects.toMatchObject({
      code: 'not_found',
      statusCode: 404,
    })
    await expect(review({ held: crops(NEWER).slice(1) })).rejects.toMatchObject({
      code: 'retained_proposal_binding_invalid',
    })
  })
})
