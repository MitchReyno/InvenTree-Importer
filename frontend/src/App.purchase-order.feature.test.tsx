import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, expect, test } from 'vitest'
import {
  type ManualOrderPlanDto,
  type ManualPrepareScopeDto,
  type ManualPreviewDto,
  type ManualRunDto,
  type PreparationNodeDto,
} from '@invimport/contracts'
import { testId } from '@invimport/contracts/testing'
import App from './App'
import {
  appServer,
  batchId,
  fixture,
  identity,
  manualWorkspace,
  warmUpBatchRoute,
} from './test/app-feature'
import { render } from './test/render'

const lot = fixture.lots[0]!
const RUN = testId('e', 1)
const DRAFT = testId('d', 1)
const READ_AT = '2026-12-30T01:00:00.000Z'

const orderPlan = (chosen: boolean): ManualOrderPlanDto => ({
  existing: null,
  supplier_label: 'Mouser',
  number: 'SO-77',
  purchase_date: '2026-11-02',
  description: 'Bench Intake: Separate packets',
  currency: 'AUD',
  note: null,
  receiving: 'receive',
  lots: [
    {
      lot_id: lot.id,
      added: 'received',
      line: {
        state: 'new',
        supplier_part: { pk: '7101', number: 'M-144', placeholder: false },
        packs: '10',
        pack_size: '1',
        price: { amount: '0.35', currency: 'AUD' },
      },
    },
  ],
  finishes: { offered: true, chosen, outstanding: [] },
  warnings: [],
})

/** One preparation of the shared batch's lot, on a new order. */
const prepared = (n: number, finishes: boolean): ManualPreviewDto => ({
  id: testId('f', n),
  batch_id: batchId,
  selected_lot_ids: [lot.id],
  remaining_lot_ids: [],
  plan_sha256: String(n).repeat(64),
  review_fingerprint: 'b'.repeat(64),
  target_revision: fixture.revision,
  capability: 'owned-fake-effects/5',
  effects: [
    {
      lot_id: lot.id,
      lot_label: lot.label,
      part_label: 'Shared resistor',
      quantity: '10',
      location_id: null,
      location_label: '',
      contribution_key: lot.contribution_key,
      barcode: '',
      part_id: '29',
    },
  ],
  order_plan: orderPlan(finishes),
})

const node = (
  value: Pick<PreparationNodeDto, 'key' | 'kind' | 'label'> & Partial<PreparationNodeDto>,
) => ({
  state: 'new' as const,
  parent_key: null,
  location_key: null,
  lot_id: null,
  part_subject_id: null,
  detail: null,
  ...value,
})

const nodes = [
  node({ key: 'order:1', kind: 'purchase_order', label: 'SO-77' }),
  node({
    key: 'line:1',
    kind: 'order_line',
    label: '10 × M-144',
    parent_key: 'order:1',
    lot_id: lot.id,
  }),
]

const round: ManualRunDto = {
  run_id: RUN,
  approval_id: testId('e', 2),
  preparation_id: testId('f', 2),
  batch_id: batchId,
  revision: '3',
  round_number: '1',
  state: 'settled_complete',
  effect_certainty: 'none',
  confirmed_stock_ids: [],
  attributed_stock_ids: [],
  cancellation_requested: false,
  dispatch_state: 'finished',
  operations: [],
  round_order: {
    draft_id: DRAFT,
    pk: '12',
    number: 'PO-0012',
    made: 'made',
    last_read: { status: 'placed', read_at: READ_AT },
  },
  cursor: fixture.cursor,
}

/** A server whose lot is reviewed, prepared on a new order, and applied once approved. */
function orderServer() {
  const server = appServer()
  let preparation = prepared(1, true)
  let runs: ManualRunDto[] = []
  const asked: ManualPrepareScopeDto[] = []
  server.on('GET /api/v1/connection-status', () => ({
    ...identity,
    target: {
      state: 'reachable',
      freshness: 'fresh',
      observed_at: READ_AT,
      failure_code: null,
      navigation_url: 'http://127.0.0.1:4320/',
      label: '127.0.0.1:4320',
      kind: 'owned_test',
      writes: 'owned_test',
      write_label: null,
      purchase_orders: true,
    },
  }))
  server.on('GET /api/v1/batches/{id}/manual', () => ({
    ...manualWorkspace(server.batch),
    lots: [{ lot_id: lot.id, reviewed: true, issues: [] }],
    preparations: runs.length ? [] : [preparation],
    runs,
  }))
  server.on('POST /api/v1/batches/{id}/preparations', (request) => {
    const body = request.body as ManualPrepareScopeDto
    asked.push(body)
    preparation = prepared(2, body.finishes_order ?? true)
    return { status: 'prepared', preparation }
  })
  server.on('GET /api/v1/preparations/{id}/tree', (request) => ({
    preparation_id: request.params.id,
    plan_version: 'bench-stock-plan/5',
    nodes,
    complete: true,
  }))
  server.on('POST /api/v1/preparations/{id}/approvals', () => {
    runs = [round]
    return { run_id: RUN, approval_id: round.approval_id, preparation_id: round.preparation_id }
  })
  return { server, asked }
}

beforeAll(warmUpBatchRoute)

test('an order is prepared to stay open, approved, and shown with its status once made', async () => {
  const user = userEvent.setup()
  const { asked } = orderServer()
  location.hash = `${batchId}/changes/ready/${testId('f', 1)}`
  render(<App />)

  const order = await screen.findByRole('region', { name: 'Purchase order' })
  expect(within(order).getByText('SO-77')).toBeVisible()
  expect(await screen.findByText('10 × M-144')).toBeVisible()
  await user.click(within(order).getByRole('checkbox', { name: 'This finishes the order' }))
  await waitFor(() =>
    expect(asked).toEqual([
      expect.objectContaining({ selected_lot_ids: [lot.id], finishes_order: false }),
    ]),
  )
  await waitFor(() =>
    expect(screen.getByRole('checkbox', { name: 'This finishes the order' })).not.toBeChecked(),
  )

  await user.click(
    await screen.findByRole('button', { name: 'Approve 1 lot and add to InvenTree' }),
  )
  expect(await screen.findByRole('link', { name: 'PO-0012' })).toHaveAttribute(
    'href',
    'http://127.0.0.1:4320/web/purchasing/purchase-order/12/',
  )
  expect(screen.getByText(/^Placed when last read/)).toBeVisible()
  expect(screen.getByText(/is still open in InvenTree/)).toBeVisible()
})
