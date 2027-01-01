import type { PoolClient } from 'pg'
import { validate, type MediaSnapshotDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { sha256 } from '#/digest.ts'
import {
  confirmedFills,
  datasheetVersions,
  fillConfirmations,
  fillsOf,
  parameterConfirmations,
  partAttachmentModes,
  proposalBacksFill,
} from './fills.service.ts'

const LOT = '11111111-1111-4111-8111-111111111111'
const OTHER_LOT = '22222222-2222-4222-8222-222222222222'
const PART = '33333333-3333-4333-8333-333333333333'
const PDF = '44444444-4444-4444-8444-444444444444'
const PHOTO = '55555555-5555-4555-8555-555555555555'
const REMOVED = '66666666-6666-4666-8666-666666666666'

/** One evidence item holding one original. */
function original(versionId: string, mediaType: 'image/png' | 'application/pdf') {
  const evidenceId = versionId.replace(/^./, 'a')
  return {
    id: evidenceId,
    label: 'File',
    group_id: null,
    linked_subject_ids: [],
    versions: [
      {
        id: versionId,
        evidence_id: evidenceId,
        kind: 'original' as const,
        digest: 'c'.repeat(64),
        byte_size: '10',
        media_type: mediaType,
        state: 'ready',
        decoder_build: 'decoder',
        recipe: null,
        pages: [],
      },
    ],
  }
}

type Selection = Partial<MediaSnapshotDto['attachments'][number]>

/** A photo and a PDF, with each selection the PDF as the lot's Part attachment unless changed. */
function media(...selections: Selection[]): MediaSnapshotDto {
  const snapshot = {
    batch_id: '77777777-7777-4777-8777-777777777777',
    revision: '1',
    evidence: [original(PHOTO, 'image/png'), original(PDF, 'application/pdf')],
    attachments: selections.map((selection, index) => ({
      id: `88888888-8888-4888-8888-88888888888${index}`,
      subject_id: LOT,
      mode: 'selected' as const,
      version_id: PDF,
      destination: 'part_attachment' as const,
      ...selection,
    })),
    groups: [],
    derivations: [],
  }
  validate('MediaSnapshot', snapshot)
  return snapshot as MediaSnapshotDto
}

const fill = { lotId: 'lot-1', proposalId: 'proposal-1', templatePk: '4', value: '10 k' }
const research = {
  schema_version: 'research/1',
  parameters: [
    { template: null, value: '10 k' },
    { template: { pk: '4' }, value: '10 k' },
  ],
}

interface Row {
  lot_id: string
  part_pk: string
  template_pk: string
  value: string | null
  source_kind: 'proposal' | 'operator'
  source_proposal_id: string | null
  expected_row_pk: string | null
  expected_data: string | null
}

const operatorRow: Row = {
  lot_id: 'lot-1',
  part_pk: '9',
  template_pk: '4',
  value: '10 k',
  source_kind: 'operator',
  source_proposal_id: null,
  expected_row_pk: null,
  expected_data: null,
}
const proposalRow: Row = {
  ...operatorRow,
  template_pk: '5',
  source_kind: 'proposal',
  source_proposal_id: 'proposal-1',
}

interface Store {
  /** The proposal's value under the lot's Match state now; absent when the lot has moved on. */
  proposal?: unknown
  /** Its stale reason; undefined for a proposal that relies on nothing, which has no facts. */
  stale?: string | null
  /** The lot's newest Research output; the proposal itself unless a newer one replaced it. */
  newest?: { value: unknown; stale: boolean }
  rows?: Row[]
}

function store({ proposal, stale, newest, rows = [] }: Store) {
  const latest = newest ?? { value: proposal, stale: false }
  const value_bytes = Buffer.from(JSON.stringify(latest.value ?? {}))
  const fake = fakePool([
    {
      match: 'ORDER BY member.joined_at DESC',
      reply: () => [
        {
          id: newest ? 'proposal-2' : 'proposal-1',
          value_bytes,
          value_digest: sha256(value_bytes),
          stale: latest.stale,
        },
      ],
    },
    {
      match: 'JOIN public.processing_proposal_match pm',
      reply: () => (proposal === undefined ? [] : [{ value: proposal }]),
    },
    { match: 'FROM public.capture_fill_confirmation', reply: () => rows },
    {
      match: 'AS provisional_question_ids',
      reply: () =>
        stale === undefined ? [] : [{ id: 'proposal-1', stale, provisional_question_ids: [] }],
    },
    // No identity rests on a broken basis, and no proposal's lot has moved on in Match.
    { match: 'WITH RECURSIVE', reply: () => [] },
  ])
  return { ...fake, client: fake.pool as unknown as PoolClient }
}

describe('fills.service', () => {
  test('a confirmed datasheet is a PDF selected as a Part attachment, by subject', () => {
    const versions = datasheetVersions(
      media({}, { subject_id: PART }, { subject_id: OTHER_LOT, version_id: PHOTO }),
    )

    assert.deepEqual(
      [...versions],
      [
        [LOT, PDF],
        [PART, PDF],
      ],
    )
  })

  test('declined, unset, lot-only and unknown selections are not datasheets', () => {
    const versions = datasheetVersions(
      media(
        { mode: 'declined', version_id: null },
        { mode: 'unset', version_id: null },
        { destination: 'lot_attachment' },
        { version_id: REMOVED },
      ),
    )

    assert.strictEqual(versions.size, 0)
  })

  test('a Part’s attachment is answered by a file or by none, and not while it is unset', () => {
    const modes = partAttachmentModes(
      media(
        { subject_id: PART, mode: 'declined', version_id: null },
        { subject_id: OTHER_LOT, version_id: PHOTO },
        { mode: 'unset', version_id: null },
        { destination: 'lot_attachment', mode: 'declined', version_id: null },
      ),
    )

    assert.deepEqual(
      [...modes],
      [
        [PART, 'declined'],
        [OTHER_LOT, 'selected'],
      ],
    )
  })

  test('a proposal that does not give the exact value never backs a fill', async () => {
    const refused = [
      undefined,
      { ...research, schema_version: 'examine/1' },
      { ...research, parameters: [{ template: { pk: '5' }, value: '10 k' }] },
      { ...research, parameters: [{ template: { pk: '4' }, value: '10k' }] },
      { ...research, parameters: 'none' },
      { schema_version: 'research/1' },
    ]
    for (const proposal of refused) {
      const { client, queries } = store({ proposal })

      assert.isFalse(await proposalBacksFill(client, 'batch-1', fill), JSON.stringify(proposal))
      // Refused on the value alone, before its currentness is read.
      assert.lengthOf(queries, 1)
      assert.deepEqual(queries[0]!.values, ['proposal-1', 'batch-1', 'lot-1'])
    }
  })

  test('a current proposal giving the exact value backs a fill, and a stale one does not', async () => {
    const backs = (stale?: string | null) =>
      proposalBacksFill(store({ proposal: research, stale }).client, 'batch-1', fill)

    assert.isTrue(await backs(null))
    assert.isTrue(await backs(undefined))
    assert.isFalse(await backs('source_superseded'))
  })

  test('a replaced proposal backs a fill only while the newer one is current and agrees', async () => {
    const backs = (value: unknown, stale = false) => {
      const { client } = store({ proposal: research, stale: null, newest: { value, stale } })
      return proposalBacksFill(client, 'batch-1', fill)
    }

    assert.isTrue(await backs(research))
    assert.isFalse(await backs(research, true))
    assert.isFalse(await backs({ ...research, parameters: [] }))
  })

  test("an operator's confirmation stands, and a cleared one is left out", async () => {
    const { client } = store({
      rows: [operatorRow, { ...operatorRow, template_pk: '6', value: null }],
    })

    assert.deepEqual(await fillConfirmations(client, 'batch-1', ['lot-1']), [
      {
        lot_id: 'lot-1',
        part_pk: '9',
        template_pk: '4',
        value: '10 k',
        source: { kind: 'operator' },
      },
    ])
  })

  test('a value that replaces another is a change, never a fill', async () => {
    const changed = { ...operatorRow, template_pk: '7', expected_row_pk: '55', expected_data: '1' }
    const rows = [operatorRow, changed]

    const confirmed = await parameterConfirmations(store({ rows }).client, 'batch-1', ['lot-1'])
    assert.deepEqual(
      confirmed.map(({ template_pk, expected }) => [template_pk, expected]),
      [
        ['4', null],
        ['7', { row_pk: '55', data: '1' }],
      ],
    )
    assert.deepEqual(
      fillsOf(confirmed),
      await fillConfirmations(store({ rows }).client, 'batch-1', ['lot-1']),
    )
    assert.lengthOf(fillsOf(confirmed), 1)
  })

  test('a confirmation taken from a proposal keeps naming it while it backs the value', async () => {
    const proposal = { ...research, parameters: [{ template: { pk: '5' }, value: '10 k' }] }
    const { client } = store({ proposal, stale: null, rows: [proposalRow] })

    assert.deepEqual(await fillConfirmations(client, 'batch-1', ['lot-1']), [
      {
        lot_id: 'lot-1',
        part_pk: '9',
        template_pk: '5',
        value: '10 k',
        source: { kind: 'proposal', proposal_id: 'proposal-1' },
      },
    ])
  })

  test('one whose proposal no longer backs it waits for the operator again', async () => {
    const { client } = store({ rows: [operatorRow, proposalRow] })
    const kept = await fillConfirmations(client, 'batch-1', ['lot-1'])

    assert.deepEqual(
      kept.map((row) => row.template_pk),
      ['4'],
    )
  })

  // TODO(#1169): confirmedFills has no case with lots selected.
  test('no lots have no fills, without a read', async () => {
    const { client, queries } = store({})
    const binding = { actorId: 'a', targetId: 't', targetContextId: 'c' }

    assert.deepEqual(await confirmedFills(client, binding, 'batch-1', []), [])
    assert.deepEqual(queries, [])
  })
})
