import type { CaptureSnapshotDto } from '@invimport/contracts'
import { canonicalRecord } from '@invimport/contracts/json'
import { testId } from '@invimport/contracts/testing'
import type { PoolClient } from 'pg'
import { assert, describe, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { sha256 } from '#/digest.ts'
import type { MediaInputVersion } from '#/media/inputs.service.ts'
import { mediaInputs, originalVersion, selected } from '#test/support/media-inputs.ts'
import type { ManualConfig } from './authority.service.ts'
import type { LotPartChanges, ParameterState } from './existing-part-choices.ts'
import { evidenceVersion } from './media/media-plan.ts'
import { NOTHING_MADE, type MadeByLot } from './earlier-rounds.service.ts'
import type { ManualMaterial } from './model.ts'
import {
  datasheetSubjects,
  EMPTY_STAGE_SCOPE,
  selectedDatasheet,
  stageEvidenceIds,
  stageScope,
  stockImageKey,
  type ConfirmedParameter,
  type StageFacts,
} from './stage-plan.service.ts'

const LOTS = [testId('a', 1), testId('a', 2)]
const PARTS = [testId('a', 11), testId('a', 12)]
const pdf = originalVersion(1, 'application/pdf')
const otherPdf = originalVersion(2, 'application/pdf')
const photo = originalVersion(3)

const snapshot = {
  id: testId('b', 1),
  lots: LOTS.map((id, index) => ({ id, part_subject_id: PARTS[index] })),
  observations: ['Old name', 'Resistance'].map((label) => ({
    model: 'parameter_template',
    pk: '5',
    label,
  })),
} as unknown as CaptureSnapshotDto

/** Both lots' media, with the file selected as each one's Part attachment. */
function material(...files: (MediaInputVersion | undefined)[]) {
  const inputs = files.flatMap((file, index) => {
    const subject = PARTS[index]!
    return file
      ? [
          [
            subject,
            mediaInputs(subject, [file], [selected(index, subject, file, 'part_attachment')]),
          ],
        ]
      : []
  }) as [string, ReturnType<typeof mediaInputs>][]
  return {
    mediaInputs: new Map(inputs),
    partChanges: new Map(),
  } as unknown as ManualMaterial
}

type Target = NonNullable<StageFacts['target']>

/** A fill lot of Part 9, which has an image and a datasheet and lacks nothing, unless changed. */
function facts(target: Partial<Target> = {}, decision: StageFacts['decision'] = 'fill_gaps') {
  return {
    decision,
    target: {
      pk: '9',
      image: 'present',
      datasheet: 'present',
      parameters: { state: 'known', missing: [] },
      ...target,
    },
    outcome_revision: '1',
    identity_revision: '1',
  } as unknown as StageFacts
}

interface Options {
  files?: (MediaInputVersion | undefined)[]
  confirmed?: Record<string, ConfirmedParameter[]>
  capable?: boolean
  /** What each lot changes of its Part, by lot. */
  changes?: Record<string, LotPartChanges>
  changesExistingParts?: boolean
  proposals?: unknown[]
  madeBefore?: MadeByLot
}

/** Plans the lots with media off, so every existing Part's lot also lacks its stock photo. */
async function plan(
  lots: StageFacts[],
  {
    files = [],
    confirmed = {},
    capable = true,
    changes = {},
    changesExistingParts = false,
    proposals = [],
    madeBefore,
  }: Options = {},
) {
  const { pool } = fakePool([
    {
      match: 'public.processing_proposal_match',
      reply: () =>
        proposals.map((value) => {
          const bytes = Buffer.from(canonicalRecord(value))
          return { value_bytes: bytes, value_digest: sha256(bytes) }
        }),
    },
  ])
  const effects = lots.map((lot, index) => ({
    lot_id: LOTS[index]!,
    part_id: lot.target?.pk ?? null,
  }))
  const scope = await stageScope(
    pool as unknown as PoolClient,
    { mediaEnabled: false } as ManualConfig,
    snapshot,
    {
      ...material(...files),
      partChanges: new Map(Object.entries(changes)),
      effects,
    } as unknown as ManualMaterial,
    [],
    new Map(lots.map((lot, index) => [LOTS[index]!, lot])),
    capable,
    {
      confirmedFills: async (_client, _batch, lotIds) =>
        new Map(Object.entries(confirmed).filter(([lot]) => lotIds.includes(lot))),
      changesExistingParts,
      ...(madeBefore ? { madeBefore: () => madeBefore } : {}),
    },
  )
  const issues = scope.issues
    .filter((issue) => issue.code !== 'stock_image_required')
    .map((issue) => [issue.code, issue.lot_id])
  return { ...scope, codes: issues }
}

const missing = (template: string, row: string | null = null) => ({
  parameters: { state: 'known' as const, missing: [{ template, row }] },
})

describe('stage-plan.service', () => {
  test('a preparation with no decided lots adds nothing', async () => {
    assert.strictEqual(
      await stageScope(
        fakePool([]).pool as unknown as PoolClient,
        {} as ManualConfig,
        snapshot,
        material(),
        [],
        new Map(),
        true,
      ),
      EMPTY_STAGE_SCOPE,
    )
  })

  test('only a PDF selected for the Part is a datasheet', () => {
    assert.deepEqual(selectedDatasheet(material(pdf), PARTS[0]!)!.version, pdf)
    assert.isUndefined(selectedDatasheet(material(photo), PARTS[0]!))
    assert.isUndefined(selectedDatasheet(material(pdf), PARTS[1]!))
  })

  test("a fill lot's datasheet leaves the ordinary Part attachments", () => {
    const decisions = new Map<string, StageFacts['decision']>([
      [LOTS[0]!, 'fill_gaps'],
      [LOTS[1]!, 'add_stock'],
    ])

    assert.deepEqual(
      [...datasheetSubjects(snapshot, material(pdf, otherPdf), decisions)],
      [PARTS[0]],
    )
  })

  test('stock for an existing Part needs a stock photo, and a Part photo when it has none', async () => {
    const scope = await plan([
      facts({}, 'add_stock'),
      facts({ image: 'absent', pk: '8' }, 'add_stock'),
    ])
    const photos = scope.issues.filter((issue) => issue.code === 'stock_image_required')

    assert.deepEqual(
      photos.map((issue) => issue.lot_id),
      LOTS,
    )
    assert.deepEqual(scope.codes, [['part_image_required', LOTS[1]]])
    assert.deepEqual((await plan([{ ...facts({}, 'new_part'), target: null }])).issues, [])
  })

  test('a fact no read could establish blocks the lot, never reading as absent', async () => {
    const unknown = facts({
      image: 'unknown',
      datasheet: 'unknown',
      parameters: { state: 'unknown' },
    })
    const scope = await plan([unknown], { files: [pdf] })

    assert.deepEqual(
      scope.codes.map(([code]) => code),
      ['part_image_unknown', 'datasheet_unknown', 'fill_parameters_unknown'],
    )
    assert.deepEqual(scope.gapsFills, [])
  })

  test('a selected datasheet fills a Part without one, once for lots that agree', async () => {
    const absent = facts({ datasheet: 'absent' })
    const scope = await plan([absent, absent], { files: [pdf, pdf] })

    assert.deepEqual(scope.codes, [])
    assert.deepEqual(scope.gapsFills, [
      {
        kind: 'datasheet',
        partSubjectId: PARTS[0]!,
        part: '9',
        artifactKey: testId('e', 0),
        version: evidenceVersion(pdf, [pdf]),
        expected: { datasheet: null },
      },
    ])
    assert.deepEqual(scope.versions, [pdf])
  })

  test('lots of one Part with different datasheets, or a Part that has one, are blocked', async () => {
    const absent = facts({ datasheet: 'absent' })
    const differing = await plan([absent, absent], { files: [pdf, otherPdf] })
    const present = await plan([facts()], { files: [pdf] })

    assert.deepEqual(differing.codes, [
      ['datasheet_choice_required', LOTS[0]],
      ['datasheet_choice_required', LOTS[1]],
    ])
    assert.deepEqual(differing.gapsFills, [])
    assert.deepEqual(present.codes, [['datasheet_present', LOTS[0]]])
  })

  test("a datasheet Research found asks for its file, by the lot's newest research only", async () => {
    const found = { schema_version: 'research/1', datasheet: { url: 'https://a.example/d.pdf' } }
    const without = { schema_version: 'research/1' }
    const absent = facts({ datasheet: 'absent' })

    assert.deepEqual(
      (await plan([absent], { proposals: [{ schema_version: 'images/1' }, found] })).codes,
      [['datasheet_file_required', LOTS[0]]],
    )
    assert.deepEqual((await plan([absent], { proposals: [without, found] })).codes, [])
    assert.deepEqual((await plan([facts()], { proposals: [found] })).codes, [])
  })

  test('a confirmed parameter creates a missing row or fills an empty one', async () => {
    const lots = [facts(missing('5')), facts({ pk: '8', ...missing('5', '70') })]
    const confirmed = {
      [LOTS[0]!]: [{ template: '5', value: '10k' }],
      [LOTS[1]!]: [{ template: '5', value: '22k' }],
    }
    const scope = await plan(lots, { confirmed })

    assert.deepEqual(scope.codes, [])
    assert.deepEqual(
      scope.gapsFills.map((fill) =>
        fill.kind === 'parameter' ? [fill.part, fill.value, fill.expected] : null,
      ),
      [
        ['9', '10k', { row: null }],
        ['8', '22k', { row: '70', data: '' }],
      ],
    )
  })

  test('lots of one Part must confirm the same value, with one issue for each lot', async () => {
    const parameters = {
      state: 'known' as const,
      missing: ['5', '6'].map((template) => ({ template, row: null })),
    }
    const values = (value: string) => ['5', '6'].map((template) => ({ template, value }))
    const lots = [facts({ parameters }), facts({ parameters })]
    const same = await plan(lots, {
      confirmed: { [LOTS[0]!]: values('1'), [LOTS[1]!]: values('1') },
    })
    const differing = await plan(lots, {
      confirmed: { [LOTS[0]!]: values('1'), [LOTS[1]!]: values('2') },
    })

    assert.lengthOf(same.gapsFills, 2)
    assert.deepEqual(differing.gapsFills, [])
    assert.deepEqual(
      differing.codes,
      LOTS.map((lot) => ['parameter_choice_required', lot]),
    )
    assert.include(differing.issues.at(-1)!.message, 'Resistance and 1 more')
  })

  test('a value that cannot be written, or is no longer missing, is raised and not planned', async () => {
    const confirmed = {
      [LOTS[0]!]: [
        { template: '5', value: 'a\nb' },
        { template: '7', value: '1' },
        { template: '8', value: '1' },
      ],
    }
    const scope = await plan([facts(missing('5'))], { confirmed })

    assert.deepEqual(
      scope.codes.map(([code]) => code),
      ['invalid_parameter_fill', 'parameter_fill_no_longer_missing'],
    )
    assert.include(scope.issues.at(-1)!.message, 'parameter 7 and 1 more')
    assert.deepEqual(scope.gapsFills, [])
  })

  describe('what an earlier round of the lot filled', () => {
    const made = { runId: testId('d', 1), round: '1', confirmedSince: false }
    const confirmed = { [LOTS[0]!]: [{ template: '5', value: '10k' }] }
    const madeBefore: MadeByLot = { ...NOTHING_MADE, parameter: () => made, datasheet: () => made }
    const holding = (state: ParameterState, target: Partial<Target> = {}) =>
      ({
        ...facts(target),
        changes: { parameters: [{ template: '5', state }], companies: [] },
      }) as StageFacts

    test('is done while the Part has it', async () => {
      const held = await plan([holding('held')], { confirmed, madeBefore })
      assert.isEmpty(held.codes)
      assert.isEmpty(held.gapsFills)
      const changed = await plan([holding('expected')], { confirmed, madeBefore })
      assert.deepEqual(changed.codes, [['parameter_fill_no_longer_missing', LOTS[0]]])
      const unread = await plan([holding('unknown')], { confirmed, madeBefore })
      assert.deepEqual(unread.codes, [['inventory_read_unavailable', LOTS[0]]])
      assert.isEmpty((await plan([facts()], { files: [pdf], madeBefore })).codes)
    })

    test('is asked about once it is gone, and sent again only when confirmed since', async () => {
      const gone = [holding('expected', missing('5'))]
      const undone = await plan(gone, { confirmed, madeBefore })
      assert.deepEqual(undone.codes, [['made_change_undone', LOTS[0]]])
      assert.isEmpty(undone.gapsFills)
      const again = { ...madeBefore, parameter: () => ({ ...made, confirmedSince: true }) }
      const sent = await plan(gone, { confirmed, madeBefore: again })
      assert.isEmpty(sent.codes)
      assert.lengthOf(sent.gapsFills, 1)
    })
  })

  test('a deployment without the third effects version refuses fills, not empty scopes', async () => {
    const confirmed = { [LOTS[0]!]: [{ template: '5', value: '10k' }] }

    assert.deepEqual((await plan([facts(missing('5'))], { confirmed, capable: false })).codes, [
      ['gaps_fill_unavailable', null],
    ])
    assert.deepEqual((await plan([facts()], { capable: false })).codes, [])
  })

  describe('changes to an existing Part', () => {
    const change = {
      part_pk: '9',
      parameters: [{ template_pk: '11', value: '1%', expected: { row_pk: '5501', data: '5%' } }],
      companies: [],
    } satisfies LotPartChanges
    const made = { changes: { [LOTS[0]!]: change }, changesExistingParts: true }
    const read = (state: ParameterState) =>
      ({
        ...facts(),
        changes: { parameters: [{ template: '11', state }], companies: [] },
      }) as StageFacts

    test('are planned only once what they expect was read', async () => {
      const { existingPartChanges, codes } = await plan([read('expected')], made)
      assert.deepEqual(codes, [])
      assert.deepEqual(existingPartChanges, [
        {
          kind: 'parameter_change',
          partSubjectId: PARTS[0]!,
          part: '9',
          template: '11',
          value: '1%',
          expected: { row: '5501', data: '5%' },
        },
      ])
      const blocked = await plan([read('changed')], made)
      assert.isEmpty(blocked.existingPartChanges)
      assert.deepEqual(blocked.codes, [['existing_value_changed', LOTS[0]]])
      // A validation from before the choice has no facts for it.
      const unread = await plan([facts()], made)
      assert.isEmpty(unread.existingPartChanges)
      assert.lengthOf(unread.codes, 1)
    })

    test('a fill needs what its write needs too, where the deployment reads it', async () => {
      const confirmed = { [LOTS[0]!]: [{ template: '11', value: '1%' }] }
      const locked = { ...read('locked'), target: facts(missing('11')).target } as StageFacts
      const fifth = await plan([locked], { confirmed, changesExistingParts: true })
      assert.deepEqual(fifth.codes, [['part_locked', LOTS[0]]])
      assert.isEmpty((await plan([locked], { confirmed })).codes)
    })

    test('are named, not planned, where the deployment or the batch can’t make them', async () => {
      const code = 'existing_part_change_unavailable'
      const earlier = await plan([read('expected')], { ...made, changesExistingParts: false })
      assert.isEmpty(earlier.existingPartChanges)
      assert.deepEqual(earlier.codes, [[code, LOTS[0]]])

      const unmatched = await stageScope(
        fakePool([]).pool as unknown as PoolClient,
        {} as ManualConfig,
        snapshot,
        { ...material(), partChanges: new Map(Object.entries(made.changes)) } as ManualMaterial,
        [],
        new Map(),
        true,
        { changesExistingParts: true },
      )
      assert.deepEqual(
        unmatched.issues.map((issue) => [issue.code, issue.lot_id]),
        [[code, LOTS[0]]],
      )
    })
  })

  test("a scope's own evidence is its images, datasheets and confirmed stock photos", () => {
    const version = (item: MediaInputVersion) => evidenceVersion(item, [item])
    const attachment = (artifactKey: string) => ({
      ...version(photo),
      artifactKey,
      stockOperationKey: LOTS[0]!,
      destination: 'stock_attachment' as const,
    })
    const ids = (key: string) =>
      stageEvidenceIds({
        partImages: [{ version: version(otherPdf) }],
        gapsFills: [],
        attachments: [attachment(key)],
      })

    assert.deepEqual(
      [...ids(stockImageKey(LOTS[0]!, photo.versionId))],
      [otherPdf.versionId, photo.versionId],
    )
    assert.deepEqual([...ids(testId('e', 1))], [otherPdf.versionId])
  })
})
