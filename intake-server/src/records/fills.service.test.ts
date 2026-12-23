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

/** Answers the proposal lookup and the confirmations read; any later statement is unknown. */
function store(options: { proposal?: unknown; rows?: Row[] }) {
  const fake = fakePool([
    {
      match: 'JOIN public.processing_proposal_match pm',
      reply: () => (options.proposal === undefined ? [] : [{ value: options.proposal }]),
    },
    { match: /fill_confirmation/, reply: () => options.rows ?? [] },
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

  test("an operator's confirmation stands, and a cleared one is left out", async () => {
    const { client } = store({
      rows: [
        operatorRow,
        { ...operatorRow, template_pk: '6', value: null },
        { ...proposalRow, value: null },
      ],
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

  test('a confirmation whose proposal is gone waits for the operator again', async () => {
    const { client } = store({
      rows: [proposalRow, { ...proposalRow, source_proposal_id: null }, operatorRow],
    })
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
