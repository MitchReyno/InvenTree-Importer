import type { PoolClient } from 'pg'
import { assert, describe, expect, test } from 'vitest'
import { captureLot, TEST_IDS, testId } from '@invimport/contracts/testing'
import type { ConfirmCompanyPartChangeDto } from '@invimport/contracts'
import { STOCK_PLAN } from '#test/support/fake-executor.ts'
import { fakeManualBatch, observation } from '#test/support/fake-manual-batch.ts'
import { BATCH } from '#test/support/fake-manual-run.ts'
import { applyCatalogueDraftChange } from './catalogue-drafts.service.ts'
import {
  companyPartChoices,
  confirmCompanyPart,
  lastCompanyPartChoices,
  partsInUse,
  lotTargets,
  snapshotTargets,
} from './existing-part-choices.service.ts'

const LOT = testId('a', 1)
const PART = testId('a', 2)

/** A client that answers one query, and refuses to be asked anything it isn't given rows for. */
function client(rows?: object[]) {
  const query = async () => (rows ? { rows } : assert.fail('nothing to read'))
  return { query } as unknown as PoolClient
}

const row = (fields: object = {}) => ({
  lot_id: LOT,
  part_pk: '144',
  role: 'supplier',
  observation_id: TEST_IDS.observation,
  target_context_id: TEST_IDS.targetContext,
  company_pk: '72',
  draft_id: null,
  supplier_draft_id: null,
  number: 'SKU-1',
  ...fields,
})

const MOUSER = testId('a', 5)
const YAGEO = testId('a', 6)
const SHELF = testId('a', 7)
const MAKER = testId('a', 8)
const ELSEWHERE = testId('a', 10)
const company = (observation_id: string, pk: string, context = STOCK_PLAN.contextId) => ({
  observation_id,
  target_context_id: context,
  model: 'company' as const,
  pk,
})
const BOUGHT = { company: company(MOUSER, '72'), number: 'SKU-1' }
const drafted = (draft_id: string) => ({
  company: { draft_id, kind: 'manufacturer' as const },
  number: 'MPN-1',
})
const owner = { batchId: BATCH, actorId: testId('a', 9), targetContextId: STOCK_PLAN.contextId }

/** A batch whose lot uses Part 144, with companies it has read and one drafted manufacturer. */
async function batch() {
  const roles = (manufacturer: boolean, supplier: boolean) => ({
    kind: 'company',
    manufacturer,
    supplier,
  })
  const saved: object[] = []
  const { client: db } = fakeManualBatch({
    tables: {
      capture_observation: [
        observation(MOUSER, 'company', '72', 'Mouser', roles(false, true)),
        observation(YAGEO, 'company', '71', 'Yageo', roles(true, false)),
        observation(SHELF, 'location', '43', 'Shelf'),
        // Read before the batch was given its present target.
        {
          ...observation(ELSEWHERE, 'company', '72', 'Mouser', roles(false, true)),
          target_context_id: TEST_IDS.targetContext,
        },
      ],
    },
    routes: [
      { match: 'JOIN LATERAL', reply: () => [{ lot_id: LOT, part_pk: '144' }] },
      { match: 'SELECT DISTINCT ON (c.lot_id', reply: () => saved.slice(-1) },
      {
        match: 'INSERT INTO public.capture_company_part_confirmation',
        reply: ([, , lot, part, role, read, draft, supplier, number]) => {
          const drafts = { draft_id: draft, supplier_draft_id: supplier }
          const key = { lot_id: lot, part_pk: part, role, observation_id: read, ...drafts }
          const named = read === null ? {} : { target_context_id: STOCK_PLAN.contextId }
          saved.push(row({ ...key, target_context_id: null, ...named, number }))
          return []
        },
      },
    ],
  })
  const draft = { draft_id: MAKER, kind: 'manufacturer' as const, value: { name: 'Vishay' } }
  await applyCatalogueDraftChange(
    db,
    owner,
    { kind: 'catalogue_draft', op: 'create', drafts: [draft] },
    { observations: [], specs: [], companyPartDraftIds: [], supplierNames: [] },
    '2',
  )
  const confirm = (change: Partial<ConfirmCompanyPartChangeDto>) =>
    confirmCompanyPart(
      db,
      owner,
      {
        kind: 'confirm_company_part',
        lot_id: LOT,
        part_pk: '144',
        role: 'supplier',
        choice: BOUGHT,
        base: null,
        ...change,
      },
      '3',
    )
  return { confirm, saved }
}

describe('existing-part-choices', () => {
  test('a choice is saved over the one shown, and cleared, but not over another', async () => {
    const { confirm, saved } = await batch()
    const other = { ...BOUGHT, number: 'SKU-2' }

    await confirm({})
    await expect(confirm({ choice: other })).rejects.toThrow('record_field_changed')
    // A repeat of the saved choice is no conflict, whatever it was based on.
    await confirm({})
    await confirm({ choice: other, base: BOUGHT })
    await confirm({ choice: null, base: other })

    assert.deepEqual(
      saved.map((item) => (item as { number: string | null }).number),
      ['SKU-1', 'SKU-1', 'SKU-2', null],
    )
  })

  test('a drafted manufacturer is chosen only while the batch has the draft', async () => {
    const { confirm, saved } = await batch()

    await confirm({ role: 'manufacturer', choice: drafted(MAKER) })
    assert.deepInclude(saved.at(-1), { draft_id: MAKER, observation_id: null, number: 'MPN-1' })
    // Clearing it reads the saved choice back through its draft.
    await confirm({ role: 'manufacturer', choice: null, base: drafted(MAKER) })

    for (const [role, draft] of [
      ['supplier', MAKER],
      ['manufacturer', testId('a', 90)],
    ] as const) {
      await expect(confirm({ role, choice: drafted(draft) })).rejects.toThrow(
        'company_draft_unavailable',
      )
    }
  })

  test('refuses a choice it can’t vouch for, saving nothing', async () => {
    const refusals: [string, Partial<ConfirmCompanyPartChangeDto>][] = [
      ['existing_part_not_used', { part_pk: '9' }],
      ['invalid_company_part_number', { choice: { ...BOUGHT, number: ' ' } }],
      ['record_base_missing', { base: undefined }],
      ['company_role_incompatible', { role: 'manufacturer' }],
      ['mapping_observation_invalid', { choice: { ...BOUGHT, company: company(MOUSER, '9') } }],
      ['mapping_observation_invalid', { choice: { ...BOUGHT, company: company(SHELF, '43') } }],
      ['mapping_observation_invalid', { choice: { ...BOUGHT, company: company(ELSEWHERE, '72') } }],
      [
        'mapping_observation_invalid',
        { choice: { ...BOUGHT, company: company(MOUSER, '72', TEST_IDS.batch) } },
      ],
    ]
    for (const [code, change] of refusals) {
      const { confirm, saved } = await batch()
      await expect(confirm(change), JSON.stringify(change)).rejects.toThrow(code)
      assert.isEmpty(saved)
    }
  })

  test('a lot’s target is the existing Part its own Part names', () => {
    const value = {
      observation_id: TEST_IDS.observation,
      target_context_id: TEST_IDS.targetContext,
      model: 'part' as const,
      pk: '144',
    }
    const part = { id: PART, label: 'Part', revision: '1' }
    const lots = [captureLot({ id: LOT, part_subject_id: PART })]
    const targets = (choice: object, lotIds = [LOT]) => [
      ...snapshotTargets({ lots, parts: [{ ...part, choice }] } as never, lotIds),
    ]
    assert.deepEqual(targets({ mode: 'set', value }), [[LOT, '144']])
    assert.isEmpty(targets({ mode: 'set', value }, []))
    assert.isEmpty(targets({ mode: 'unknown' }))
  })

  test('a lot on a new Part has no target, and one with no Part is in neither', async () => {
    const rows = [
      { lot_id: LOT, part_pk: null },
      { lot_id: testId('a', 3), part_pk: '144' },
    ]
    const lots = [LOT, testId('a', 3), testId('a', 4)]
    const parts = await partsInUse(client(rows), TEST_IDS.batch, lots)
    assert.deepEqual(
      [...parts],
      [
        [LOT, null],
        [testId('a', 3), '144'],
      ],
    )
    const targets = await lotTargets(client(rows), TEST_IDS.batch, lots)
    assert.deepEqual([...targets], [[testId('a', 3), '144']])
  })

  test('the last choice is read whatever Part the lot uses, a cleared one as null', async () => {
    const rows = [row({ part_pk: '9' }), row({ number: null, observation_id: null })]
    const last = await lastCompanyPartChoices(client(rows), TEST_IDS.batch, [LOT])
    assert.deepEqual(
      last.map(({ partPk, choice }) => [partPk, choice?.number ?? null]),
      [
        ['9', 'SKU-1'],
        ['144', null],
      ],
    )
  })

  test('counts only a standing choice for the Part the lot uses now', async () => {
    const targets = new Map([[LOT, '144']])
    const read = (rows: object[]) => companyPartChoices(client(rows), TEST_IDS.batch, targets)
    assert.deepEqual(await read([row()]), [
      {
        lotId: LOT,
        partPk: '144',
        role: 'supplier',
        choice: {
          company: {
            observation_id: TEST_IDS.observation,
            target_context_id: TEST_IDS.targetContext,
            model: 'company',
            pk: '72',
          },
          number: 'SKU-1',
        },
      },
    ])
    assert.isEmpty(await read([row({ part_pk: '9' })]))
    assert.isEmpty(await read([row({ number: null, observation_id: null })]))
    assert.isEmpty(await companyPartChoices(client(), TEST_IDS.batch, new Map()))
  })
})
