import type { PoolClient } from 'pg'
import type { MediaSnapshotDto } from '@invimport/contracts'
import { assert, describe, test } from 'vitest'
import { fakePool } from '@invimport/test-kit/fake-pool'
import {
  confirmedFills,
  datasheetVersions,
  fillConfirmations,
  proposalBacksFill,
} from './fills.service.ts'

const PDF = 'pdf-version'
const PHOTO = 'photo-version'

type Selection = Partial<MediaSnapshotDto['attachments'][number]>

function media(...selections: Selection[]) {
  return {
    evidence: [
      { versions: [{ id: PHOTO, media_type: 'image/png' }] },
      { versions: [{ id: PDF, media_type: 'application/pdf' }] },
    ],
    attachments: selections.map((selection) => ({
      subject_id: 'lot-1',
      mode: 'selected',
      version_id: PDF,
      destination: 'part_attachment',
      ...selection,
    })),
  } as unknown as MediaSnapshotDto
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
}

const operatorRow: Row = {
  lot_id: 'lot-1',
  part_pk: '9',
  template_pk: '4',
  value: '10 k',
  source_kind: 'operator',
  source_proposal_id: null,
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
  rows?: Row[]
}

function store({ proposal, stale, rows = [] }: Store) {
  const fake = fakePool([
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
      media({}, { subject_id: 'part-1' }, { subject_id: 'lot-2', version_id: PHOTO }),
    )

    assert.deepEqual(
      [...versions],
      [
        ['lot-1', PDF],
        ['part-1', PDF],
      ],
    )
  })

  test('declined, unset, lot-only and unknown selections are not datasheets', () => {
    const versions = datasheetVersions(
      media(
        { mode: 'declined' },
        { mode: 'unset', version_id: null },
        { destination: 'lot_attachment' },
        { version_id: null },
        { version_id: 'removed-version' },
      ),
    )

    assert.strictEqual(versions.size, 0)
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

  test('no lots have no fills, without a read', async () => {
    const { client, queries } = store({})
    const binding = { actorId: 'a', targetId: 't', targetContextId: 'c' }

    assert.deepEqual(await confirmedFills(client, binding, 'batch-1', []), [])
    assert.deepEqual(queries, [])
  })
})
