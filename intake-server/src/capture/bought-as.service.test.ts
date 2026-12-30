import type { PoolClient } from 'pg'
import type { BoughtAsBasisDto, BoughtAsDto, ChooseBoughtAsChangeDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { fakePool } from '@invimport/test-kit/fake-pool'
import { assert, describe, expect, test } from 'vitest'
import type { BoughtAsRow } from './bought-as.repository.ts'
import { chooseBoughtAs, countingBoughtAs, keptBoughtAs } from './bought-as.service.ts'

const [LOT, PART, DRAFT] = [testId('a', 1), testId('a', 2), testId('a', 3)]
const owner = { batchId: testId('b', 1), actorId: testId('b', 2) }
const BASIS: BoughtAsBasisDto = {
  part: { pk: '144' },
  supplier: { pk: '72' },
  numbers: ['M-1', 'M-2'],
}

/** A batch whose lot uses that Part, or a new one, over the rows a save keeps. */
function batch(usedPart: string | null = '144') {
  const saved: BoughtAsRow[] = []
  const { pool } = fakePool([
    { match: 'JOIN LATERAL', reply: () => (usedPart ? [{ lot_id: LOT, part_pk: usedPart }] : []) },
    { match: 'FROM public.capture_bought_as', reply: () => saved.slice(-1) },
    {
      match: 'INSERT INTO public.capture_bought_as',
      reply: ([, , lot, part, subject, supplier, draft, numbers, pk, number, none]) => {
        saved.push({
          lot_id: lot,
          part_pk: part,
          part_subject_id: subject,
          supplier_pk: supplier,
          supplier_draft_id: draft,
          numbers,
          supplier_part_pk: pk,
          number,
          no_number: none,
        } as BoughtAsRow)
        return []
      },
    },
    { match: 'capture_reference_draft', reply: () => [] },
  ])
  const client = pool as unknown as PoolClient
  const choose = (choice: BoughtAsDto | null, fields: Partial<ChooseBoughtAsChangeDto> = {}) =>
    chooseBoughtAs(
      client,
      owner,
      { kind: 'choose_bought_as', lot_id: LOT, basis: BASIS, choice, base: null, ...fields },
      '3',
    )
  const kept = async () => (await keptBoughtAs(client, owner.batchId, [LOT])).get(LOT)
  return { choose, kept, saved }
}

describe('bought-as.service', () => {
  test('each kind of choice is kept with what it was made for, and one can be taken back', async () => {
    const { choose, kept } = batch()
    const choices: BoughtAsDto[] = [{ pk: '3001' }, { number: 'M-9' }, { no_number: true }]
    let base: BoughtAsDto | null = null
    for (const choice of choices) {
      await choose(choice, { base })
      assert.deepEqual(await kept(), { basis: BASIS, choice })
      base = choice
    }
    await choose(null, { base })
    assert.isUndefined(await kept())
  })

  test('a choice isn’t saved over one the page didn’t show', async () => {
    const { choose, saved } = batch()
    await choose({ pk: '3001' })
    await expect(choose({ pk: '3002' })).rejects.toThrow('record_field_changed')
    // A repeat of the saved choice is no conflict.
    await choose({ pk: '3001' })
    assert.lengthOf(saved, 2)
  })

  test('one that no longer counts is as good as none', async () => {
    const { choose, kept } = batch()
    await choose({ pk: '3001' })
    const basis = { ...BASIS, numbers: ['M-3'] }
    assert.isUndefined(countingBoughtAs(await kept(), basis))
    await choose({ pk: '3002' }, { basis })
    assert.deepEqual(countingBoughtAs(await kept(), basis), { pk: '3002' })
  })

  test('a choice for another Part than the lot uses is refused', async () => {
    const isNew = { ...BASIS, part: { part_subject_id: PART } }
    await expect(batch('145').choose({ pk: '3001' })).rejects.toThrow('record_field_changed')
    await expect(batch(null).choose({ pk: '3001' })).rejects.toThrow('record_field_changed')
    await expect(batch().choose({ pk: '3001' }, { basis: isNew })).rejects.toThrow(
      'record_field_changed',
    )
    const { choose, kept } = batch(null)
    await choose({ number: 'N-1' }, { basis: isNew })
    assert.deepEqual((await kept())!.basis, isNew)
  })

  test('a new supplier must be one of the batch’s', async () => {
    const basis = { ...BASIS, supplier: { draft_id: DRAFT } }
    await expect(batch().choose({ pk: '3001' }, { basis })).rejects.toThrow(
      'company_draft_unavailable',
    )
  })
})
