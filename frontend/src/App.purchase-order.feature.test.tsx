import { screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeAll, expect, test } from 'vitest'
import {
  type ManualOrderPlanDto,
  type ManualPrepareScopeDto,
  type ManualPreviewDto,
  type ManualRunDto,
  type PreparationNodeDto,
  type SupportedEffectResultDto,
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
const archive = {
  file_count: '2',
  left_out: [{ name: '003 invoice.pdf', byte_size: '6291456' }],
}

const prepared = (n: number, finishes: boolean, attaches = true): ManualPreviewDto => ({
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
      location_id: '43',
      location_label: 'Location 43',
      contribution_key: lot.contribution_key,
      barcode: '',
      part_id: '29',
    },
  ],
  order_plan: orderPlan(finishes),
  evidence_archive: { ...archive, chosen: attaches, held_already: false, byte_size: '4194304' },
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

const ORDER_NODE = `order:${DRAFT}`

/** As `orderNodes` and `preparationTree` in intake-server/src/review/preparation build them. */
const nodes = [
  node({ key: 'location:43', kind: 'location', label: 'Location 43', state: 'exists' }),
  node({ key: 'part:pk:29', kind: 'part', label: 'Shared resistor', state: 'exists' }),
  node({
    key: `stock:${lot.id}`,
    kind: 'stock_item',
    label: `${lot.label} · 10`,
    parent_key: 'part:pk:29',
    location_key: 'location:43',
    lot_id: lot.id,
  }),
  node({
    key: ORDER_NODE,
    kind: 'purchase_order',
    label: 'Order from Mouser',
    detail: 'SO-77 · 2026-11-02',
  }),
  node({
    key: `order_line:${lot.id}`,
    kind: 'order_line',
    label: `${lot.label} · M-144`,
    detail: '10 pcs · 0.35 AUD each',
    parent_key: ORDER_NODE,
    lot_id: lot.id,
  }),
]

const [ORDER_STEP, LINE_STEP, ISSUE_STEP] = [1, 2, 3].map((n) => testId('c', n)) as [
  string,
  string,
  string,
]

const step = (
  value: Pick<SupportedEffectResultDto, 'operation_key' | 'kind' | 'label' | 'inputs'> & {
    pk: string
  } & Partial<SupportedEffectResultDto>,
): SupportedEffectResultDto => {
  const { pk, ...rest } = value
  return {
    part_subject_id: lot.id,
    dependencies: [],
    certainty: 'confirmed',
    remote_pks: [pk],
    verification: null,
    recovery_action: 'verify_effect',
    ...rest,
  }
}

/** One lot received on a new order that stays open, as an apply of it leaves the round. */
const round: ManualRunDto = {
  run_id: RUN,
  approval_id: testId('e', 2),
  preparation_id: testId('f', 2),
  batch_id: batchId,
  revision: '3',
  round_number: '1',
  capability: 'owned-fake-effects/5',
  state: 'settled_complete',
  effect_certainty: 'confirmed',
  confirmed_stock_ids: ['9101'],
  attributed_stock_ids: ['9101'],
  cancellation_requested: false,
  dispatch_state: 'finished',
  record_files: {
    state: 'ended',
    ended: 'done',
    total: 2,
    attached: 2,
    unattached: [],
    can_attach: false,
    can_stop: false,
    round_archive: { ...archive, result: 'attached' },
  },
  operations: [
    {
      operation_key: lot.id,
      lot_id: lot.id,
      lot_label: lot.label,
      quantity: '10',
      certainty: 'confirmed',
      remote_pk: '9101',
      part_label: 'Shared resistor',
      location_label: 'Location 43',
      recovery_allowed: false,
    },
  ],
  supported_effects: [
    step({
      operation_key: ORDER_STEP,
      part_subject_id: DRAFT,
      kind: 'create_order',
      label: 'Create the purchase order',
      inputs: {
        description: 'Bench Intake: Separate packets',
        supplier: '7002',
        supplier_reference: 'SO-77',
        tag: 'bench-order-1',
      },
      pk: '12',
    }),
    step({
      operation_key: LINE_STEP,
      kind: 'create_order_line',
      label: 'Add the lot’s line to the order',
      dependencies: [ORDER_STEP],
      inputs: {
        order_operation_key: ORDER_STEP,
        part: '7101',
        quantity: '10',
        reference: 'bench-line-1',
      },
      pk: '17',
    }),
    step({
      operation_key: ISSUE_STEP,
      part_subject_id: DRAFT,
      kind: 'issue_order',
      label: 'Issue the order',
      dependencies: [ORDER_STEP, LINE_STEP],
      inputs: { order_operation_key: ORDER_STEP },
      verification: 'matches',
      pk: '12',
    }),
    step({
      operation_key: lot.id,
      kind: 'create_stock',
      label: lot.label,
      inputs: {},
      pk: '9101',
    }),
  ],
  part_attachments: [],
  part_outputs: [],
  attachments: [],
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
    preparation = prepared(2, body.finishes_order ?? true, body.attaches_archive ?? true)
    return { status: 'prepared', preparation }
  })
  server.on('GET /api/v1/preparations/{id}/tree', (request) => ({
    preparation_id: request.params.id,
    plan_version: 'bench-effects-plan/5',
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
  expect(await screen.findByText(`${lot.label} · M-144`)).toBeVisible()
  await user.click(within(order).getByRole('checkbox', { name: 'This finishes the order' }))
  await waitFor(() =>
    expect(asked).toEqual([
      expect.objectContaining({ selected_lot_ids: [lot.id], finishes_order: false }),
    ]),
  )
  await waitFor(() =>
    expect(screen.getByRole('checkbox', { name: 'This finishes the order' })).not.toBeChecked(),
  )

  // The zip is left off and put back, and the order stays open through both.
  const name = 'Attach the batch’s photos and documents to the order'
  for (const attaches_archive of [false, true]) {
    await user.click(screen.getByRole('checkbox', { name }))
    await waitFor(() =>
      expect(asked.at(-1)).toMatchObject({ finishes_order: false, attaches_archive }),
    )
    await waitFor(() =>
      expect((screen.getByRole('checkbox', { name }) as HTMLInputElement).checked).toBe(
        attaches_archive,
      ),
    )
  }

  await user.click(
    await screen.findByRole('button', { name: 'Approve 1 lot and add to InvenTree' }),
  )
  expect(await screen.findByRole('link', { name: 'PO-0012' })).toHaveAttribute(
    'href',
    'http://127.0.0.1:4320/web/purchasing/purchase-order/12/',
  )
  expect(screen.getByText(/^Placed when last read/)).toBeVisible()
  expect(screen.getByText(/It was still open when last read/)).toBeVisible()
  expect(
    screen.getByText('A zip of 2 photos and documents is attached to the order.'),
  ).toBeVisible()
  await user.click(screen.getByText('Left out to fit InvenTree’s upload limit · 1'))
  expect(screen.getByText(/003 invoice\.pdf/)).toBeVisible()
})
