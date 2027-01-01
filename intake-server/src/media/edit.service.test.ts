import type {
  MediaEditDto,
  MediaLitViewRecipeDto,
  RotatedMediaRecipeDto,
} from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { MediaEvidence } from '@invimport/contracts/media'
import { randomUUID } from 'node:crypto'
import { assert, describe, expect, test } from 'vitest'
import {
  fakeMediaBatch,
  FAKE_BATCH,
  PAGE,
  photoDigest,
  photoIds,
  type FakeMediaBatch,
} from '#test/support/fake-media-batch.ts'
import { editMedia } from './edit.service.ts'

const [LOT, RETIRED, PART] = [testId('a', 1), testId('a', 2), testId('a', 3)]
const [BAG, GONE] = [testId('9', 1), testId('9', 2)]
const [first, second] = [photoIds(1), photoIds(2)]

/** Two photos, the first in a bag and the second removed, with an active and a retired lot. */
const BATCH: FakeMediaBatch = {
  photos: [
    { n: 1, group: BAG },
    { n: 2, group: BAG, removed: true },
  ],
  lots: [LOT, RETIRED],
  retiredLots: [RETIRED],
  parts: [PART],
  groups: [
    { id: BAG, label: 'Bag' },
    { id: GONE, label: 'Gone', retired: true },
  ],
}

const NO_IMPACT: Extract<MediaEditDto['change'], { kind: 'remove' }>['confirmed_impact'] = {
  lot_ids: [],
  sole_evidence_lot_ids: [],
  cleared_image_lot_ids: [],
  selected_attachment_of: [],
}

async function edit(change: MediaEditDto['change'], batch: FakeMediaBatch = {}) {
  const db = fakeMediaBatch({ ...BATCH, ...batch })
  await editMedia(db.pool, db.binding, FAKE_BATCH, randomUUID(), { expected_revision: '4', change })
  return db
}
const refuses = (change: MediaEditDto['change'], code: string, batch?: FakeMediaBatch) =>
  expect(edit(change, batch)).rejects.toMatchObject({ code })

/** A 100 pixel square of the first photo, from its middle. */
const recipe = (changes: Partial<RotatedMediaRecipeDto> = {}): RotatedMediaRecipeDto => ({
  version: 'documentary-rotated-region/1',
  source_version_id: first.original,
  source_digest: photoDigest(1),
  page: 1,
  source_width: PAGE.width,
  source_height: PAGE.height,
  center_x_micro: '320000000',
  center_y_micro: '240000000',
  width_micro: '100000000',
  height_micro: '100000000',
  rotation_millidegrees: 0,
  output_width: 100,
  output_height: 100,
  aspect_ratio: null,
  ...changes,
})

describe('edit.service', () => {
  test('an edit is recorded at the next revision, which its event names', async () => {
    const { written, queries } = await edit({ kind: 'group', label: 'Reel' })

    assert.deepInclude(written('media_group')[0], { batch_id: FAKE_BATCH, label: 'Reel' })
    assert.lengthOf(
      queries.filter(({ text }) => text.startsWith('update "media_batch"')),
      1,
    )
    const [event] = written('ui_event')
    assert.strictEqual(event!.kind, 'media_changed')
    assert.deepEqual(JSON.parse(String(event!.public_bytes)), {
      batch_id: FAKE_BATCH,
      revision: '5',
    })
  })

  test('removing and restoring have events of their own', async () => {
    const kind = async (change: MediaEditDto['change']) =>
      (await edit(change)).written('ui_event')[0]!.kind

    assert.strictEqual(
      await kind({ kind: 'remove', evidence_ids: [first.evidence], confirmed_impact: NO_IMPACT }),
      'media_removed',
    )
    assert.strictEqual(
      await kind({ kind: 'restore', evidence_ids: [second.evidence] }),
      'media_restored',
    )
  })

  test('a delete that would do anything but what was confirmed is refused, removing nothing', async () => {
    const db = fakeMediaBatch({ ...BATCH, photos: [{ n: 1, lots: [LOT] }] })
    const remove = (confirmed_impact: typeof NO_IMPACT) =>
      editMedia(db.pool, db.binding, FAKE_BATCH, randomUUID(), {
        expected_revision: '4',
        change: { kind: 'remove', evidence_ids: [first.evidence], confirmed_impact },
      })

    await expect(remove(NO_IMPACT)).rejects.toMatchObject({
      code: 'impact_changed',
      statusCode: 409,
    })
    assert.isEmpty(db.written('media_evidence_removal'))

    await remove({
      lot_ids: [LOT],
      sole_evidence_lot_ids: [LOT],
      cleared_image_lot_ids: [],
      selected_attachment_of: [],
    })
    assert.lengthOf(db.written('media_evidence_removal'), 1)
  })

  test('a delete must say which lots lose a confirmed image cropped from it', async () => {
    const crop: MediaLitViewRecipeDto = {
      version: 'bench-intake-view/2',
      source_version_id: first.original,
      source_digest: photoDigest(1),
      page: 1,
      page_width: PAGE.width,
      page_height: PAGE.height,
      view: {
        region: { x: 0, y: 0, width: 100, height: 100 },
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
    const db = fakeMediaBatch({
      ...BATCH,
      photos: [{ n: 1 }],
      crops: [{ id: testId('c', 11), of: 1, recipe: crop, state: 'ready' }],
      images: [
        { lot: LOT, stock: [testId('c', 11)] },
        { lot: RETIRED, stock: [testId('c', 11)] },
      ],
    })
    const remove = (cleared_image_lot_ids: string[]) =>
      editMedia(db.pool, db.binding, FAKE_BATCH, randomUUID(), {
        expected_revision: '4',
        change: {
          kind: 'remove',
          evidence_ids: [first.evidence],
          confirmed_impact: { ...NO_IMPACT, cleared_image_lot_ids },
        },
      })

    await expect(remove([])).rejects.toMatchObject({ code: 'impact_changed' })
    // The retired lot's images are cleared too, but no page shows that lot.
    await remove([LOT])
    assert.lengthOf(db.written('media_evidence_removal'), 1)
  })

  describe('groups', () => {
    test('ungrouping retires the group and takes out every member, removed ones too', async () => {
      const { written } = await edit({ kind: 'ungroup', group_id: BAG })

      assert.deepEqual(
        written('media_group_selection').map((row) => [row.evidence_id, row.group_id]),
        [
          [first.evidence, null],
          [second.evidence, null],
        ],
      )
      assert.deepInclude(written('media_group_history')[0], { label: 'Bag', retired: true })
    })

    test('renaming keeps the group and its members', async () => {
      const { written } = await edit({ kind: 'rename_group', group_id: BAG, label: 'Bag 1' })

      assert.deepInclude(written('media_group_history')[0], { label: 'Bag 1', retired: false })
      assert.lengthOf(written('media_group_selection'), 0)
    })

    test('a retired group is not found, and a batch holds 100', async () => {
      const groups = Array.from({ length: 100 }, (_, index) => ({
        id: testId('9', index + 1),
        label: 'Bag',
      }))

      await refuses({ kind: 'rename_group', group_id: GONE, label: 'Back' }, 'not_found')
      await refuses({ kind: 'move', evidence_id: first.evidence, group_id: GONE }, 'not_found')
      await refuses({ kind: 'group', label: 'Reel' }, 'media_capacity', { groups })
    })

    test('moving several photos is refused whole for one that is removed', async () => {
      const both = [first.evidence, second.evidence]
      const moved = await edit(
        { kind: 'move_many', evidence_ids: both, group_id: BAG },
        { photos: [{ n: 1 }, { n: 2 }] },
      )

      assert.deepEqual(
        moved.written('media_group_selection').map((row) => row.evidence_id),
        both,
      )
      await refuses(
        { kind: 'move_many', evidence_ids: both, group_id: null },
        'media_evidence_removed',
      )
    })
  })

  test('a note is kept for a present photo only', async () => {
    const note = (id: string) =>
      ({ kind: 'evidence_note', evidence_id: id, text: 'Blurred.' }) as const

    assert.deepInclude((await edit(note(first.evidence))).written('media_evidence_note')[0], {
      evidence_id: first.evidence,
      revision: '5',
      text: 'Blurred.',
    })
    await refuses(note(second.evidence), 'media_evidence_removed')
    await refuses(note(testId('d', 9)), 'not_found')
  })

  test('a photo is linked to a part or an active lot of the batch', async () => {
    const link = (subject_id: string, evidence_id = first.evidence) =>
      ({ kind: 'link', evidence_id, subject_id, linked: true }) as const

    for (const subject of [LOT, PART]) {
      const { written } = await edit(link(subject))
      assert.deepInclude(written('media_subject_link')[0], { subject_id: subject, linked: true })
    }
    await refuses(link(RETIRED), 'lot_retired')
    await refuses(link(testId('a', 9)), 'not_found')
    await refuses(link(LOT, second.evidence), 'media_evidence_removed')
  })

  describe('attachments', () => {
    const attach = (
      subject_id: string,
      version_id: string | null = first.original,
      changes: object = {},
    ) =>
      ({
        kind: 'select_attachment',
        subject_id,
        mode: version_id ? 'selected' : 'declined',
        version_id,
        destination: 'lot_attachment',
        ...changes,
      }) as Extract<MediaEditDto['change'], { kind: 'select_attachment' }>

    test('a ready photo is attached to a lot or a part, and either can be declined', async () => {
      const lot = await edit(attach(LOT))
      const part = await edit(attach(PART, null, { destination: 'part_attachment' }))

      assert.deepInclude(lot.written('media_attachment_selection')[0], {
        subject_id: LOT,
        subject_kind: 'lot',
        mode: 'selected',
        version_id: first.original,
      })
      assert.deepInclude(part.written('media_attachment_selection')[0], {
        subject_id: PART,
        subject_kind: 'part',
        mode: 'declined',
        version_id: null,
      })
    })

    test('a choice that contradicts itself or its subject is refused', async () => {
      await refuses(attach(LOT, null, { mode: 'selected' }), 'invalid_attachment_selection')
      await refuses(
        attach(LOT, first.original, { mode: 'declined' }),
        'invalid_attachment_selection',
      )
      await refuses(attach(PART), 'not_found')
      await refuses(attach(RETIRED), 'lot_retired')
    })

    test('a photo that is removed or still preparing cannot be attached', async () => {
      await refuses(attach(LOT, second.original), 'media_evidence_removed')
      await refuses(attach(LOT), 'media_not_ready', { photos: [{ n: 1, state: null }] })
    })
  })

  describe('crops', () => {
    const derive = (changes?: Partial<RotatedMediaRecipeDto>, id?: string) =>
      ({
        kind: 'derive',
        evidence_id: first.evidence,
        recipe: recipe(changes),
        ...(id ? { derivation_id: id } : {}),
      }) as const
    /** The insert that keeps a derivation unless its ID is taken. */
    const derived = (rows: string[][]) => ({
      routes: [{ match: 'insert into "media_derivation"', reply: () => rows }],
    })
    const ID = testId('c', 11)

    test('a crop is requested as a decode of its original', async () => {
      const { written, queries } = await edit(derive({}, ID), derived([[ID]]))

      assert.isTrue(queries.some(({ text }) => text.startsWith('insert into "media_derivation"')))
      assert.deepInclude(written('media_decode_command')[0], {
        version_id: first.original,
        derivation_id: ID,
      })
    })

    test('an ID already used is a conflict', async () => {
      await refuses(derive({}, ID), 'media_resource_conflict', derived([]))
    })

    test('a recipe for another page, size or source is refused', async () => {
      for (const changes of [
        { source_digest: photoDigest(2) },
        { page: 2 },
        { source_width: 641 },
        // The square would run off the page's left edge.
        { center_x_micro: '10000000' },
      ]) {
        await refuses(derive(changes), 'invalid_recipe_source', derived([[ID]]))
      }
    })

    test('a photo holds a limited number of versions, waiting ones included', async () => {
      const limit = MediaEvidence.properties.versions.maxItems!
      const crops = Array.from({ length: limit - 1 }, (_, index) => ({
        id: testId('c', index + 20),
        of: 1,
        recipe: recipe({ rotation_millidegrees: index }),
        state: null,
      }))

      await refuses(derive({}, ID), 'media_capacity', { ...derived([[ID]]), crops })
      await edit(derive({}, ID), { ...derived([[ID]]), crops: crops.slice(1) })
    })
  })

  describe('page extracts', () => {
    const ID = testId('c', 11)
    const pages = (first_page: number, last_page: number, changes: object = {}) => ({
      version: 'pdf-page-extract/1' as const,
      source_version_id: first.original,
      source_digest: photoDigest(1),
      first_page,
      last_page,
      ...changes,
    })
    const extract = (first_page: number, last_page: number, changes?: object) =>
      ({
        kind: 'derive',
        evidence_id: first.evidence,
        derivation_id: ID,
        recipe: pages(first_page, last_page, changes),
      }) as const
    const pdf = (photo: object = {}, batch: FakeMediaBatch = {}): FakeMediaBatch => ({
      photos: [{ n: 1, pdfPages: 5, ...photo }],
      routes: [{ match: 'insert into "media_derivation"', reply: () => [[ID]] }],
      ...batch,
    })
    const TOO_LONG = { pdfPages: 0, state: 'limit_exceeded' }

    test('a run of a PDF’s pages is requested as a decode of its original', async () => {
      const { written } = await edit(extract(2, 5), pdf())

      assert.deepInclude(written('media_decode_command')[0], {
        version_id: first.original,
        derivation_id: ID,
      })
    })

    test('a range that is backwards, too long or past the end is refused with its reason', async () => {
      await refuses(extract(3, 2), 'page_range_invalid', pdf())
      await refuses(extract(1, 31), 'page_range_too_long', pdf(TOO_LONG))
      await refuses(extract(5, 6), 'page_range_out_of_bounds', pdf())
    })

    test('a PDF too long to preview can be cut, wherever its end is', async () => {
      const { written } = await edit(extract(140, 142), pdf(TOO_LONG))

      assert.lengthOf(written('media_decode_command'), 1)
    })

    test('only the opened PDF original it names can be cut', async () => {
      await refuses(extract(1, 1), 'invalid_recipe_source', { photos: [{ n: 1 }] })
      await refuses(extract(1, 1), 'invalid_recipe_source', pdf({ state: 'malformed' }))
      await refuses(extract(1, 1), 'invalid_recipe_source', pdf({ state: null }))
      const other = { source_digest: photoDigest(2) }
      await refuses(extract(1, 1, other), 'invalid_recipe_source', pdf())
    })

    test('the same pages are cut once, unless the first attempt failed', async () => {
      const made = (state: 'ready' | null | 'malformed') =>
        pdf({}, { crops: [{ id: testId('c', 20), of: 1, recipe: pages(2, 3), state }] })

      for (const [state, commands] of [
        ['ready', 0],
        [null, 0],
        ['malformed', 1],
      ] as const) {
        const { written } = await edit(extract(2, 3), made(state))
        assert.lengthOf(written('media_decode_command'), commands, String(state))
      }
    })

    test('an extract, or a PDF too long to preview, can be attached whole', async () => {
      const attach = (version_id: string) =>
        ({
          kind: 'select_attachment',
          subject_id: PART,
          mode: 'selected',
          version_id,
          destination: 'part_attachment',
        }) as const
      const extracted = pdf(TOO_LONG, {
        crops: [{ id: ID, of: 1, recipe: pages(2, 3), state: 'ready' }],
      })

      for (const version of [ID, first.original]) {
        const { written } = await edit(attach(version), extracted)
        assert.strictEqual(written('media_attachment_selection')[0]!.version_id, version)
      }
      await refuses(attach(first.original), 'media_not_ready', pdf({ state: 'malformed' }))
    })
  })

  test('a repeated command changes nothing, and is answered with the batch as it is', async () => {
    const key = randomUUID()
    const input: MediaEditDto = { expected_revision: '4', change: { kind: 'group', label: 'Reel' } }
    const once = fakeMediaBatch(BATCH)
    await editMedia(once.pool, once.binding, FAKE_BATCH, key, input)
    const [kept] = once.written('idempotency_record')
    // Another edit was saved after this one was.
    const again = fakeMediaBatch({
      ...BATCH,
      revision: '6',
      routes: [
        {
          match: 'from "idempotency_record"',
          reply: () => [[kept!.semantic_bytes, kept!.semantic_digest, kept!.response_bytes]],
        },
      ],
    })

    const replayed = await editMedia(again.pool, again.binding, FAKE_BATCH, key, input)

    assert.strictEqual(replayed.revision, '6')
    assert.lengthOf(again.written('media_group'), 0)
  })
})
