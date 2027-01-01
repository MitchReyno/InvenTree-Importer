import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { act, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import { beforeEach, expect, test } from 'vitest'
import {
  emptySettingsIntent,
  type CaptureBatchSettingsChangeDto,
  type CapturePurchaseOrderDto,
  type CaptureSettingsIntentDto,
  type CaptureSnapshotDto,
  type ManualWorkspaceDto,
  type RoundOrderDto,
} from '@invimport/contracts'
import { IntakeRequestError } from '@invimport/contracts/client'
import type { SettingsPorts } from '#/capture/types'
import { createServerQueryClient } from '#/queries/client'
import { serverQueryKey } from '#/queries/scope'
import { fixtureScope, render } from '#/test/render'
import { BatchSettingsPanel } from './BatchSettingsPanel'

const DRAFT = 'd0000000-0000-4000-8000-000000000001'
const SUPPLIER = 'd0000000-0000-4000-8000-000000000002'
const ORDER: CapturePurchaseOrderDto = {
  draft_id: DRAFT,
  enabled: true,
  receiving: 'receive',
  missing_sku: 'link',
}

const batch = {
  ...EMPTY_CAPTURE,
  id: '10000000-0000-4000-8000-000000000001',
  title: 'Two packets',
  revision: '1',
  archived: false,
  defaults: { location: { mode: 'clear' } },
  lots: [],
  parts: [],
  notes: [],
  observations: [],
} as unknown as CaptureSnapshotDto

function settled(intent: Partial<CaptureSettingsIntentDto>, orderNote?: string) {
  const value: CaptureSettingsIntentDto = {
    ...emptySettingsIntent(),
    supplier: { absent: false, selection: { mode: 'draft', draft_id: SUPPLIER } },
    ...intent,
  }
  const drafts = [
    {
      draft_id: SUPPLIER,
      kind: 'company' as const,
      value: { name: 'Rockby', description: '', also_manufacturer: false, logo: null },
    },
  ]
  return {
    ...batch,
    settings_intent: { value, default_location_draft: null },
    reference_drafts: drafts,
    setting_notes: orderNote ? [{ scope: 'order', text: orderNote }] : [],
  } as unknown as CaptureSnapshotDto
}

const MADE: RoundOrderDto = {
  draft_id: DRAFT,
  pk: '12',
  number: 'PO-0012',
  made: 'made',
  last_read: { status: 'placed', read_at: '2026-12-30T01:00:00.000Z' },
}

const rounds = (...orders: Partial<RoundOrderDto>[]) =>
  ({
    runs: orders.map((order, index) => ({
      run_id: `run-${index + 1}`,
      round_number: String(index + 1),
      round_order: { ...MADE, ...order },
    })),
  }) as unknown as ManualWorkspaceDto

type Save = {
  change: CaptureBatchSettingsChangeDto
  accept: () => void
  refuse: (code: string, fields?: string[]) => void
}
let saves: Save[]
beforeEach(() => {
  saves = []
})

function Host({
  initial,
  workspace,
}: {
  initial: CaptureSnapshotDto
  workspace: () => ManualWorkspaceDto
}) {
  const [current, setCurrent] = useState(initial)
  const ports: SettingsPorts = {
    connected: true,
    save: (change, revision) =>
      new Promise((resolve, reject) =>
        saves.push({
          change,
          accept: () =>
            resolve({
              ...current,
              title: change.title,
              revision: String(Number(revision) + 1),
              settings_intent: { value: change.intent, default_location_draft: null } as never,
              reference_drafts: change.drafts as never,
              setting_notes: change.notes.order
                ? ([{ scope: 'order', text: change.notes.order }] as never)
                : [],
            }),
          refuse: (code, fields) => reject(new IntakeRequestError(409, code, undefined, fields)),
        }),
      ),
    accept: setCurrent,
    read: async () => current,
    workspace: async () => workspace(),
  }
  return (
    <BatchSettingsPanel
      batch={current}
      ports={ports}
      paused={false}
      observe={async () => null}
      onDirty={() => undefined}
      reload={async () => undefined}
      notesTarget={null}
      collapsible={false}
    />
  )
}

function setup(initial = batch, workspace = rounds(), purchaseOrders = true) {
  const cache = createServerQueryClient()
  cache.setQueryData(serverQueryKey(fixtureScope, 'header-connection'), {
    target: {
      writes: 'local_inventree',
      purchase_orders: purchaseOrders,
      navigation_url: 'http://127.0.0.1:4320/',
      kind: 'configured',
    },
  })
  let read = workspace
  render(<Host initial={initial} workspace={() => read} />, { cache })
  const order = within(screen.getByRole('group', { name: 'Purchase order' }))
  return {
    user: userEvent.setup(),
    order,
    toggle: order.getByRole('checkbox', { name: /^Create/ }),
    /** Another window approves a round, which the next read of the rounds shows. */
    approve: (next: ManualWorkspaceDto) =>
      act(async () => {
        read = next
        await cache.invalidateQueries({ queryKey: serverQueryKey(fixtureScope, 'manual') })
      }),
  }
}

const saved = async (count: number) => {
  await waitFor(() => expect(saves).toHaveLength(count), { timeout: 2000 })
  return saves[count - 1]
}

const accept = (save: Save) => act(async () => save.accept())

test('turned on, the order receives its lots and links one without a number', async () => {
  const { user, order, toggle } = setup()
  expect(toggle).not.toBeChecked()
  expect(order.queryByRole('radio')).toBeNull()

  await user.click(toggle)
  const { change } = await saved(1)
  expect(change.intent.purchase_order).toEqual({ ...ORDER, draft_id: expect.any(String) })
  expect(order.getByRole('radio', { name: 'Receive the lots on it' })).toBeChecked()
  expect(order.getByRole('radio', { name: 'Link without a line' })).toBeChecked()
  expect(order.getByText('The order needs a supplier. Choose one above.')).toBeVisible()
  expect(order.getByRole('button', { name: /^Order number/ })).toHaveTextContent(
    /No number will be sent unless one is entered/,
  )
})

test('turned off, the order keeps every value, and turned on again is another order', async () => {
  const number = { mode: 'manual' as const, value: 'R-771' }
  const initial = settled(
    {
      order: { reference: number, purchase_date: { mode: 'none' } },
      purchase_order: { ...ORDER, receiving: 'link', missing_sku: 'ask' },
    },
    'Two parcels',
  )
  const { user, order, toggle } = setup(initial)
  expect(order.getByDisplayValue('Two parcels')).toBeVisible()

  await user.click(toggle)
  const off = await saved(1)
  expect(off.change.intent.purchase_order).toMatchObject({ draft_id: DRAFT, enabled: false })
  expect(off.change).toMatchObject({ intent: { order: { reference: number } } })
  expect(off.change.notes.order).toBe('Two parcels')
  await accept(off)

  await user.click(toggle)
  const on = (await saved(2)).change.intent.purchase_order!
  expect(on).toMatchObject({ enabled: true, receiving: 'link', missing_sku: 'ask' })
  expect(on.draft_id).not.toBe(DRAFT)
})

test('an order that is on can be turned off where none can be made', async () => {
  const { user, toggle } = setup(settled({ purchase_order: ORDER }), rounds(), false)
  await user.click(toggle)
  expect((await saved(1)).change.intent.purchase_order).toMatchObject({ enabled: false })
  expect(await screen.findByText(/not yet available/)).toBeInTheDocument()
})

test('each choice is saved as it is made', async () => {
  const { user, order } = setup(settled({ purchase_order: ORDER }))
  await user.click(order.getByRole('radio', { name: 'Only link their stock' }))
  const first = await saved(1)
  expect(first.change.intent.purchase_order).toMatchObject({ receiving: 'link' })
  await accept(first)
  await user.click(order.getByRole('radio', { name: 'Use a placeholder' }))
  expect((await saved(2)).change.intent.purchase_order).toMatchObject({
    receiving: 'link',
    missing_sku: 'placeholder',
  })
})

test('a number InvenTree would cut is refused beside its field and not sent', async () => {
  const reference = { mode: 'manual' as const, value: 'A'.repeat(64) }
  const order = { reference, purchase_date: { mode: 'auto' as const } }
  const { user, order: group } = setup(settled({ purchase_order: ORDER, order }))
  await user.click(group.getByRole('button', { name: /^Order number/ }))
  await user.type(screen.getByDisplayValue(reference.value), 'B')
  expect(
    await screen.findAllByText(
      'InvenTree keeps 64 characters of an order number, and this has 65.',
    ),
  ).not.toHaveLength(0)
  await user.type(screen.getByDisplayValue(`${reference.value}B`), '{Backspace}C{Backspace}')
  expect(saves).toHaveLength(0)
})

test('once made, what the order was made with is text and the rest can change', async () => {
  const reference = { mode: 'manual' as const, value: 'R-771' }
  const purchaseDate = { mode: 'manual' as const, value: '2026-11-02' }
  const settings = { reference, purchase_date: purchaseDate }
  const { user, order, toggle } = setup(
    settled({ purchase_order: ORDER, order: settings }),
    rounds({}),
  )

  const [link] = await order.findAllByRole('link', { name: 'PO-0012' })
  expect(link).toHaveAttribute('href', 'http://127.0.0.1:4320/web/purchasing/purchase-order/12/')
  expect(order.getByText(/^Placed ·/)).toBeVisible()
  expect(order.getByText('R-771')).toBeVisible()
  expect(order.getByText('2026-11-02')).toBeVisible()
  expect(order.queryByRole('button', { name: /^Order number|^Purchase date/ })).toBeNull()
  expect(screen.queryByRole('combobox', { name: 'Supplier' })).toBeNull()
  expect(screen.getByText('Rockby')).toBeVisible()

  await user.click(order.getByRole('radio', { name: 'Only link their stock' }))
  await accept(await saved(1))

  // InvenTree says whether it has ended, so the server decides.
  await user.click(toggle)
  await act(async () => (await saved(2)).refuse('order_already_made'))
  expect(await order.findByRole('alert')).toHaveTextContent(
    'The batch keeps PO-0012, which InvenTree still has.',
  )
  expect(toggle).toBeChecked()
  expect(screen.queryByText(/Not saved/)).toBeNull()
})

test('a change refused because the order is already made names it and is put back', async () => {
  const { user, order } = setup(settled({ purchase_order: ORDER }))
  await user.click(screen.getByRole('checkbox', { name: 'No supplier' }))
  const save = await saved(1)
  expect(save.change.intent.supplier.absent).toBe(true)
  await user.type(screen.getByLabelText('Batch title'), '!')
  await act(async () => save.refuse('order_already_made', ['supplier']))
  expect(await order.findByRole('alert')).toHaveTextContent(
    'The change to the supplier wasn’t saved, because this batch’s order is already made',
  )
  expect(screen.getByRole('checkbox', { name: 'No supplier' })).not.toBeChecked()
  // The title changed with it is still sent.
  const again = await saved(2)
  expect(again.change).toMatchObject({
    title: 'Two packets!',
    intent: { supplier: { absent: false } },
  })
})

test('an order that ended says how to start another', async () => {
  const ended = { status: 'cancelled' as const, read_at: '2026-12-30T02:00:00.000Z' }
  const { user, order, toggle } = setup(
    settled({ purchase_order: ORDER }),
    rounds({}, { last_read: ended }),
  )
  expect(await order.findByText(/is cancelled in InvenTree.*Turn this off, then on/)).toBeVisible()
  // The server holds these until it is turned off.
  expect(order.queryByRole('button', { name: /^Order number/ })).toBeNull()
  // Turned on again before it is known to be off, it is still another order.
  await user.click(toggle)
  await user.click(toggle)
  await accept(await saved(1))
  const again = (await saved(2)).change.intent.purchase_order!
  expect(again.enabled).toBe(true)
  expect(again.draft_id).not.toBe(DRAFT)
})

test('an order that ended unseen, turned off and on, is started anew once refused', async () => {
  // Its last read says placed, as nothing has read it since it was cancelled.
  const { user, toggle } = setup(settled({ purchase_order: ORDER }), rounds({}))
  await user.click(toggle)
  await user.click(toggle)
  await accept(await saved(1))
  const same = await saved(2)
  expect(same.change.intent.purchase_order!.draft_id).toBe(DRAFT)
  await act(async () => same.refuse('order_ended'))
  const { change } = await saved(3)
  expect(change.intent.purchase_order).toMatchObject({ enabled: true })
  expect(change.intent.purchase_order!.draft_id).not.toBe(DRAFT)
  expect(screen.queryByText(/Not saved/)).toBeNull()
})

test('a refused order field leaves the other choices as they were made', async () => {
  const { user, order } = setup(settled({ purchase_order: ORDER }))
  await user.click(screen.getByRole('checkbox', { name: 'No supplier' }))
  const save = await saved(1)
  await user.click(order.getByRole('radio', { name: 'Only link their stock' }))
  await act(async () => save.refuse('order_already_made', ['supplier']))
  expect((await saved(2)).change.intent).toMatchObject({
    supplier: { absent: false },
    purchase_order: { draft_id: DRAFT, receiving: 'link' },
  })
})

test('a save the server can’t take an order in says so', async () => {
  const { user, toggle } = setup()
  await user.click(toggle)
  await act(async () => (await saved(1)).refuse('purchase_order_unavailable'))
  expect(
    await screen.findByText(/Not saved · This server can’t make purchase orders/),
  ).toBeVisible()
})

test('a number being typed when another window approves the round goes back', async () => {
  const reference = { mode: 'manual' as const, value: 'R-771' }
  const settings = { reference, purchase_date: { mode: 'auto' as const } }
  const { user, order, approve } = setup(settled({ purchase_order: ORDER, order: settings }))
  await user.click(order.getByRole('button', { name: /^Order number/ }))
  await user.clear(screen.getByDisplayValue('R-771'))
  await approve(rounds({}))
  expect(await order.findByText('R-771')).toBeVisible()
  await user.click(order.getByRole('radio', { name: 'Only link their stock' }))
  expect((await saved(1)).change.intent).toMatchObject({
    order: { reference },
    purchase_order: { receiving: 'link' },
  })
})

test('a new supplier being edited when another window approves the round goes back', async () => {
  const { user, order, approve } = setup(settled({ purchase_order: ORDER }))
  await user.clear(screen.getByDisplayValue('Rockby'))
  await approve(rounds({}))
  expect(await screen.findByText('Rockby')).toBeVisible()
  // A cleared name would hold every later setting back.
  await user.click(order.getByRole('radio', { name: 'Only link their stock' }))
  const { change } = await saved(1)
  expect(change.intent.purchase_order).toMatchObject({ receiving: 'link' })
  expect(change.drafts).toMatchObject([{ draft_id: SUPPLIER, value: { name: 'Rockby' } }])
})

test('a rename the server refuses, sent before the round was read, goes back', async () => {
  const { user } = setup(settled({ purchase_order: ORDER }))
  await user.type(screen.getByDisplayValue('Rockby'), 'X')
  const sent = await saved(1)
  expect(sent.change.drafts).toMatchObject([{ value: { name: 'RockbyX' } }])
  await act(async () => sent.refuse('order_already_made', ['supplier']))
  expect(await screen.findByDisplayValue('Rockby')).toBeVisible()
})

test('an order kept as InvenTree has it holds nothing', async () => {
  const { order } = setup(settled({ purchase_order: ORDER }), rounds({ made: 'kept' }))
  expect(await order.findByText(/though it isn’t what this batch asked for/)).toBeVisible()
  expect(order.getByRole('button', { name: /^Purchase date/ })).toBeEnabled()
})

test('an order that may be made holds its settings and names the round that settles it', async () => {
  const unread = { made: 'unknown' as const, pk: null, number: null, last_read: null }
  const { order } = setup(settled({ purchase_order: ORDER }), rounds(unread))
  expect(await order.findByText(/isn’t known yet whether InvenTree has this order/)).toBeVisible()
  expect(order.getByRole('link', { name: 'Round 1' })).toHaveAttribute(
    'href',
    expect.stringContaining('run-1'),
  )
  expect(order.queryByRole('button', { name: /^Order number/ })).toBeNull()
})
