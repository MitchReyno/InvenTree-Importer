import { screen } from '@testing-library/react'
import { describe, expect, test, vi } from 'vitest'
import type {
  BatchRecordDto,
  CaptureSnapshotDto,
  LotBoughtAsDto,
  LotRoundDto,
} from '@invimport/contracts'
import { LOT_1, partBatch } from '#/test/existing-part'
import { render } from '#/test/render'
import { RecordDetail } from './RecordDetail'

const record = {
  key: `stock_item:${LOT_1}`,
  type: 'stock_item',
  label: 'Bag 1',
  state: 'new',
  target: null,
  fields: [],
  part_ids: [],
  lot_ids: [LOT_1],
  decision: null,
} as unknown as BatchRecordDto

/** The batch with its order setting on or off. */
const asking = (enabled: boolean) =>
  ({
    ...partBatch,
    settings_intent: { value: { purchase_order: { enabled } } },
  }) as unknown as CaptureSnapshotDto

function show(batch: CaptureSnapshotDto, rounds?: ReadonlyMap<string, LotRoundDto>) {
  const readBoughtAs = vi.fn(async (): Promise<LotBoughtAsDto> => ({ state: 'unavailable' }))
  render(
    <RecordDetail
      batch={batch}
      record={record}
      save={vi.fn()}
      disabled={false}
      reportFor={() => vi.fn()}
      readBoughtAs={readBoughtAs}
      rounds={rounds}
    />,
  )
  return readBoughtAs
}

const section = () => screen.queryByRole('region', { name: 'Bought as' })

describe('RecordDetail', () => {
  test('a lot of a batch that asks for an order says what it was bought as', async () => {
    expect(show(asking(true))).toHaveBeenCalledExactlyOnceWith(partBatch.id, LOT_1)
    expect(await screen.findByRole('region', { name: 'Bought as' })).toBeVisible()
  })

  test('with no order asked for, InvenTree isn’t read for it', () => {
    expect(show(asking(false))).not.toHaveBeenCalled()
    expect(section()).toBeNull()
  })

  test('nor for a lot a round has, which can’t be put on another line', () => {
    const live = { round_number: '1', run_id: null, outcome: 'made', live: true } as const
    const read = show(asking(true), new Map([[LOT_1, live]]))
    expect(read).not.toHaveBeenCalled()
    expect(section()).toBeNull()
  })
})
