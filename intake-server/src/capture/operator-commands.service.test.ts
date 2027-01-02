import type { CaptureLotContextDto, RestructureDto } from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import { assert, describe, expect, test } from 'vitest'
import { RUN } from '#test/support/fake-executor.ts'
import { chosen, fakeManualBatch, LOTS, selection } from '#test/support/fake-manual-batch.ts'
import { BATCH, PART } from '#test/support/fake-manual-run.ts'
import { lockCaptureForOperatorCommand } from './capture.service.ts'
import { applyRestructure, recordInstruction } from './operator-commands.service.ts'

const [FIRST, SECOND] = LOTS as [string, string]
const INHERIT = { mode: 'inherit' } as const
const BOUGHT = { mode: 'set', value: '2026-01-02' } as const
const context = (change: Partial<CaptureLotContextDto>): CaptureLotContextDto => ({
  supplier: INHERIT,
  purchase_date: INHERIT,
  tags: INHERIT,
  ...change,
})
const contextRow = (n: number, subject: string, value: CaptureLotContextDto) => ({
  id: testId('8', 300 + n),
  batch_id: BATCH,
  subject_id: subject,
  version: '1',
  value,
  actor_id: RUN.actorId,
  created_at: new Date('2026-01-01T00:00:00.000Z'),
})
const packaging = (n: number, subject: string, value: string) =>
  selection(n, subject, 'stock_packaging', { mode: 'set', value: { kind: value } })

const SPLIT: RestructureDto['change'] = {
  kind: 'split_lot',
  lot_id: FIRST,
  children: [
    { label: 'Loose', quantity: '4' },
    { label: 'Taped', quantity: '6' },
  ],
}
const MERGE: RestructureDto['change'] = {
  kind: 'merge_lots',
  lot_ids: [FIRST, SECOND],
  label: 'Both',
  quantity: '20',
  part_subject_id: PART,
  confirm_same_physical_contribution: true,
}

/** What a lot was said to be bought as, as Capture keeps it. */
const boughtAs = (lotId: string, supplierPart: string) => ({
  lot_id: lotId,
  part_pk: '144',
  part_subject_id: null,
  supplier_pk: '72',
  supplier_draft_id: null,
  numbers: [],
  supplier_part_pk: supplierPart,
  number: null,
  no_number: null,
})

function batch(choices: ReturnType<typeof boughtAs>[] = []) {
  /** By lot made, the supplier part it was said to be bought as. */
  const carried: [string, string][] = []
  const world = fakeManualBatch({
    routes: [
      {
        match: 'INSERT INTO public.capture_bought_as',
        reply: ([, , lotId, , , , , , supplierPart]) => {
          carried.push([lotId as string, supplierPart as string])
          return []
        },
      },
      { match: 'FROM public.capture_bought_as', reply: () => choices },
    ],
  })
  const { client, config, tables } = world
  const open = () => lockCaptureForOperatorCommand(client, config, BATCH, '1')
  /** Restructures the batch and reads the lots it made back as the next command would. */
  const restructure = async (change: RestructureDto['change']) => {
    const scope = await open()
    const input = { expected_revision: '1', change }
    const { createdLots } = await applyRestructure(client, scope, input)
    const after = await scope.commit(input)
    return createdLots.map(({ lot_id }) => {
      const lot = after.lots.find((found) => found.id === lot_id)!
      return {
        quantity: lot.quantity,
        location: lot.location,
        context: after.context.find((found) => found.subject_id === lot_id)?.value,
        stock: after.stock.lots.find((found) => found.lot_id === lot_id)?.packaging,
      }
    })
  }
  return { carried, client, open, restructure, tables }
}

describe('operator-commands.service', () => {
  test('a split’s children keep the place, context and stock details of their lot', async () => {
    const { restructure, tables } = batch()
    tables.capture_context!.push(contextRow(1, FIRST, context({ purchase_date: BOUGHT })))
    tables.capture_selection!.push(packaging(40, FIRST, 'Reel'))

    const children = await restructure(SPLIT)

    assert.deepEqual(
      children,
      ['4', '6'].map((value) => ({
        quantity: { mode: 'set', value },
        location: chosen(testId('8', 3), 'location', '43'),
        context: context({ purchase_date: BOUGHT }),
        stock: { mode: 'set', value: { kind: 'Reel' } },
      })),
    )
  })

  test('what a lot was bought as goes to its children, and to a merge of lots that agree', async () => {
    const split = batch([boughtAs(FIRST, '3001')])
    await split.restructure(SPLIT)
    const children = split.tables.capture_lot!.slice(-2).map((row) => [row.id, '3001'])
    assert.deepEqual(split.carried, children as typeof split.carried)

    const agreed = batch([boughtAs(FIRST, '3001'), boughtAs(SECOND, '3001')])
    await agreed.restructure(MERGE)
    assert.lengthOf(agreed.carried, 1)
    const apart = batch([boughtAs(FIRST, '3001'), boughtAs(SECOND, '3002')])
    await apart.restructure(MERGE)
    assert.isEmpty(apart.carried)
  })

  test('a lot following the batch’s settings has children that follow them too', async () => {
    const { restructure, tables } = batch()
    tables.capture_selection = tables.capture_selection!.filter(
      (row) => row.subject_id !== FIRST || row.field !== 'location',
    )

    const [child] = await restructure(SPLIT)

    assert.deepEqual(child!.location, INHERIT)
    assert.isUndefined(child!.context)
    assert.isUndefined(child!.stock)
    assert.isFalse(
      tables.capture_selection!.some((row) => row.version === 2n && row.field === 'location'),
      'nothing is kept for it',
    )
  })

  test('a merge keeps what its lots agree on and leaves the rest to decide', async () => {
    const { restructure, tables } = batch()
    const tagged = { mode: 'set' as const, value: ['bench'] }
    tables.capture_context!.push(
      contextRow(1, FIRST, context({ purchase_date: BOUGHT, tags: tagged })),
      contextRow(2, SECOND, context({ tags: tagged })),
    )
    tables.capture_selection!.push(packaging(40, FIRST, 'Reel'), packaging(41, SECOND, 'Bag'))

    const [merged] = await restructure(MERGE)

    assert.deepEqual(merged!.context, context({ purchase_date: { mode: 'unknown' }, tags: tagged }))
    assert.deepEqual(merged!.stock, { mode: 'unknown' })
    assert.deepEqual(merged!.quantity, { mode: 'set', value: '20' })
  })

  test('a merge of lots with no context or stock details adds none, and may have no Part', async () => {
    const { restructure, tables } = batch()

    const [merged] = await restructure({ ...MERGE, part_subject_id: null })

    assert.isUndefined(merged!.context)
    assert.isUndefined(merged!.stock)
    assert.lengthOf(tables.capture_context!, 0)
    assert.isNull(tables.capture_lot!.at(-1)!.part_subject_id)
  })

  test('an instruction replaces only the text it was typed over, in its own scope', async () => {
    const { client, open, tables } = batch()
    const scope = await open()
    const instruct = (text: string, base: string) =>
      recordInstruction(client, scope, { expected_revision: '1', group_id: null, text, base })

    await expect(instruct('Count.', 'Weigh.')).rejects.toMatchObject({
      code: 'instructions_changed',
      statusCode: 412,
    })
    assert.isEmpty(tables.capture_instruction!)
    await instruct('Count.', '')
    await expect(instruct('Weigh.', '')).rejects.toMatchObject({ code: 'instructions_changed' })
    assert.lengthOf(tables.capture_instruction!, 1)
  })

  test('a failed instruction is a fault, not a missing group', async () => {
    const { client, open, tables } = batch()
    const scope = await open()
    delete tables.capture_instruction

    await expect(
      recordInstruction(client, scope, {
        expected_revision: '1',
        group_id: null,
        text: 'Count.',
        base: '',
      }),
    ).rejects.toThrow('fake_tables_unknown_sql')
  })
})
