import { EMPTY_CAPTURE } from '@invimport/contracts/testing'
import { act, cleanup, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type {
  LotRoundDto,
  CaptureSnapshotDto,
  ManualPreviewDto,
  ManualWorkspaceDto,
  PreparationNodeDto,
  PreparationTreeDto,
} from '@invimport/contracts'
import { render } from '#/test/render'
import type { ApprovalTarget } from '#/header/approval-target'
import { deferred } from '#/test/deferred'
import { ReadyToAdd } from './ReadyToAdd'
import {
  BATCH_ID,
  DRAFTS,
  LOT,
  catalogueBatch,
  catalogueNodes,
  cataloguePreview,
} from './fixtures/catalogue-round'
import {
  BATCH_ID as PART_BATCH,
  LOT as PART_LOT,
  PART,
  partBatch,
  partNodes,
  partPreview,
} from './fixtures/existing-part-round'

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`

const lots = [1, 2, 3].map((n) => id(100 + n))
const batch = {
  ...EMPTY_CAPTURE,
  id: id(1),
  archived: false,
  defaults: {
    location: {
      mode: 'set',
      value: { observation_id: id(900), target_context_id: id(901), model: 'location', pk: '43' },
    },
  },
  lots: lots.map((lot, index) => ({ id: lot, label: `Packet ${'ABC'[index]}` })),
} as unknown as CaptureSnapshotDto

/** Packet C goes to Bench bin B3; the others go to the batch default, Bin 43. */
function preview(selected: string[], n = 50): ManualPreviewDto {
  return {
    id: id(n),
    batch_id: batch.id,
    selected_lot_ids: selected,
    remaining_lot_ids: lots.filter((lot) => !selected.includes(lot)),
    plan_sha256: 'a'.repeat(64),
    review_fingerprint: 'b'.repeat(64),
    target_revision: '1',
    capability: 'owned-fake-effects/5',
    effects: selected.map((lot) => ({
      lot_id: lot,
      lot_label: batch.lots.find((value) => value.id === lot)!.label,
      part_label: 'Existing resistor',
      quantity: '10',
      location_id: lot === lots[2] ? '44' : '43',
      location_label: lot === lots[2] ? 'Bench bin B3' : 'Bin 43',
      contribution_key: id(200),
      barcode: 'bi1:x:y',
      part_id: '29',
    })),
  } as unknown as ManualPreviewDto
}

function workspace(preparations: ManualPreviewDto[]): ManualWorkspaceDto {
  return {
    lots: lots.map((lot) => ({ lot_id: lot, reviewed: true, issues: [] })),
    preparations,
  } as unknown as ManualWorkspaceDto
}

const node = (value: Partial<PreparationNodeDto> & Pick<PreparationNodeDto, 'key' | 'kind'>) =>
  ({
    label: value.key,
    state: 'new',
    parent_key: null,
    location_key: null,
    lot_id: null,
    part_subject_id: null,
    detail: null,
    ...value,
  }) as PreparationNodeDto

// TODO(#1279): the default preview has three lots on an existing Part; this shows one, on a new Part.
const treeNodes = [
  node({ key: 'category:81', kind: 'category', label: 'Resistors', state: 'exists' }),
  node({
    key: 'part:p',
    kind: 'part',
    label: 'New resistor',
    parent_key: 'category:81',
    detail: 'Through-hole · Tags: SMD',
  }),
  node({
    key: 'parameter:p',
    kind: 'parameter',
    label: 'Resistance: 4.7 kΩ',
    parent_key: 'part:p',
  }),
  node({
    key: 'supplier_part:p',
    kind: 'supplier_part',
    label: 'S-47 · DigiKey',
    parent_key: 'part:p',
    state: 'update',
  }),
  node({
    key: `stock:${lots[0]}`,
    kind: 'stock_item',
    label: 'Packet A · 10',
    parent_key: 'part:p',
    lot_id: lots[0],
  }),
]

const OWNED: ApprovalTarget = {
  writes: 'owned_test',
  label: null,
  writer: null,
  stockDetails: false,
  purchaseOrders: false,
}
const DESTINATION_WAIT = /Approval waits until the connection check says where approvals write/

function setup(
  options: {
    shown?: ManualPreviewDto | null
    current?: ManualPreviewDto[]
    /** Null when its read fails. */
    tree?: PreparationNodeDto[] | null
    complete?: boolean
    /** Null while the connection read has not said where approvals write. */
    writesTo?: ApprovalTarget | null
  } = {},
) {
  const shown = options.shown === undefined ? preview(lots) : options.shown
  const prepareLots = vi.fn()
  const approve = vi.fn()
  const { tree = treeNodes } = options
  const readTree = vi.fn(async (preparationId: string): Promise<PreparationTreeDto> => {
    if (!tree) {
      throw new Error('the tree read failed')
    }
    return {
      preparation_id: preparationId,
      plan_version: 'bench-effects-plan/5',
      nodes: tree,
      complete: options.complete ?? true,
    }
  })
  const props = {
    batch,
    workspace: workspace(options.current ?? (shown ? [shown] : [])),
    preview: shown,
    pinnedPreparationId: shown?.id,
    busy: false,
    choose: vi.fn(),
    prepareLots,
    approve,
    readTree,
    writesTo: options.writesTo === undefined ? OWNED : (options.writesTo ?? undefined),
  }
  const view = render(<ReadyToAdd {...props} />)
  return { ...view, props, prepareLots, approve }
}

type OrderPlan = NonNullable<ManualPreviewDto['order_plan']>

const openOrder = (finishes: OrderPlan['finishes']): OrderPlan => ({
  existing: null,
  supplier_label: 'Mouser',
  number: 'SO-77',
  purchase_date: null,
  description: 'Bench Intake: Two packets',
  currency: null,
  note: null,
  receiving: 'receive',
  lots: lots.map((lot_id) => ({
    lot_id,
    added: 'received',
    line: {
      state: 'new',
      supplier_part: { pk: '7101', number: 'M-144', placeholder: false },
      packs: '10',
      pack_size: '1',
      price: null,
    },
  })),
  finishes,
  warnings: [],
})

describe('ReadyToAdd', () => {
  it('marks a lot an earlier round never added, with why, and still prepares it', () => {
    const { props, rerender } = setup()
    expect(screen.queryByText(/Not added in/)).toBeNull()
    const round = {
      round_number: '2',
      run_id: null,
      outcome: 'not_made',
      live: false,
      rejected: true,
      refused_fields: ['purchase_price_currency'],
    } satisfies LotRoundDto
    const released = new Map([[lots[0], round]])
    rerender(<ReadyToAdd {...props} released={released} />)
    const box = screen.getByRole('checkbox', { name: 'Packet A' })
    expect(box).toHaveAccessibleDescription('Not added in round 2 InvenTree refused its currency.')
    expect(box).not.toHaveAttribute('aria-disabled')
    expect(screen.getAllByText(/Not added in/)).toHaveLength(1)
  })

  it('prepares the order open or finished as ticked, and keeps it open for other lots', async () => {
    const order_plan = openOrder({ offered: true, chosen: true, outstanding: [] })
    const user = userEvent.setup()
    const { prepareLots } = setup({ shown: { ...preview(lots), order_plan } })
    const box = screen.getByRole('checkbox', { name: 'This finishes the order' })
    await user.click(box)
    expect(prepareLots).toHaveBeenLastCalledWith(lots, { finishes_order: false })
    await user.click(screen.getByRole('checkbox', { name: 'Packet C' }))
    expect(prepareLots).toHaveBeenLastCalledWith(lots.slice(0, 2), { finishes_order: false })
    // What is shown is no longer the lots ticked.
    expect(box).toHaveAttribute('aria-disabled', 'true')
  })

  it('keeps an order open that was left so before the page was opened again', async () => {
    const left = { offered: true, chosen: false, outstanding: [] }
    const shown = { ...preview(lots), order_plan: openOrder(left) }
    const { prepareLots } = setup({ shown })
    await userEvent.click(screen.getByRole('checkbox', { name: 'Packet C' }))
    expect(prepareLots).toHaveBeenLastCalledWith(lots.slice(0, 2), { finishes_order: false })
  })

  it('leaves the zip off the order as ticked, and keeps each tick when the other changes', async () => {
    const evidence_archive = {
      chosen: true,
      held_already: false,
      byte_size: '1000',
      file_count: '2',
      left_out: [],
    }
    const order_plan = openOrder({ offered: true, chosen: false, outstanding: [] })
    const user = userEvent.setup()
    const { prepareLots, props, rerender } = setup({
      shown: { ...preview(lots), order_plan, evidence_archive },
    })
    const name = 'Attach the batch’s photos and documents to the order'
    await user.click(screen.getByRole('checkbox', { name }))
    const off = { finishes_order: false, attaches_archive: false }
    expect(prepareLots).toHaveBeenLastCalledWith(lots, off)

    const shown = {
      ...preview(lots),
      order_plan,
      evidence_archive: { ...evidence_archive, chosen: false },
    }
    rerender(<ReadyToAdd {...props} preview={shown} />)
    await user.click(screen.getByRole('checkbox', { name: 'This finishes the order' }))
    expect(prepareLots).toHaveBeenLastCalledWith(lots, { ...off, finishes_order: true })
    await user.click(screen.getByRole('checkbox', { name: 'Packet C' }))
    expect(prepareLots).toHaveBeenLastCalledWith(lots.slice(0, 2), { attaches_archive: false })
    expect(screen.getByRole('checkbox', { name })).toHaveAttribute('aria-disabled', 'true')
  })

  it('says that provenance files are attached, in one line and no row', async () => {
    const counts: ManualPreviewDto['record_file_counts'] = [{ model: 'stockitem', count: '3' }]
    const { unmount } = setup()
    await screen.findByRole('button', { name: 'Tree' })

    const rows = () => screen.getAllByRole('listitem').length

    const without = rows()
    expect(screen.queryByText(/provenance/)).toBeNull()
    unmount()

    setup({ shown: { ...preview(lots), record_file_counts: counts } })
    await screen.findByRole('button', { name: 'Tree' })
    expect(rows()).toBe(without)
    const region = screen.getByRole('region', { name: 'What will change in InvenTree' })
    expect(within(region).getByText(/^Also attaches up to 3 provenance files/)).toBeVisible()
    expect(region).toHaveTextContent('3 new · 1 update')
    await userEvent.click(await screen.findByRole('button', { name: 'Tree' }))
    expect(screen.getByRole('tree')).not.toHaveTextContent(/provenance/)
    expect(within(region).getByText(/^Also attaches/)).toBeVisible()
  })

  it('names a designated server in the approval action, and shows no test-target note', async () => {
    setup({
      writesTo: {
        writes: 'designated_server',
        label: 'Workshop InvenTree',
        writer: 'intake-writer',
        stockDetails: false,
        purchaseOrders: false,
      },
    })
    expect(
      screen.getByRole('button', { name: 'Approve 3 lots and add to Workshop InvenTree' }),
    ).toBeVisible()
    const footer = screen.getByRole('region', { name: 'Approve' })
    await waitFor(() => expect(footer).toHaveTextContent('3 new · 1 update'))
    expect(footer).not.toHaveTextContent(/Test InvenTree|owned test/)
  })

  it('waits to approve until it knows where approvals write, and says so', async () => {
    const user = userEvent.setup()
    // Packet A alone, whose one stock item the tree shows, so only the destination holds approval.
    const { props, rerender, approve } = setup({ shown: preview([lots[0]]), writesTo: null })
    expect(await screen.findByRole('button', { name: 'Tree' })).toBeVisible()
    const button = screen.getByRole('button', { name: 'Approve 1 lot and add to InvenTree' })
    expect(button).toBeDisabled()
    expect(screen.getByText(DESTINATION_WAIT)).toBeVisible()
    await user.click(button)
    expect(approve).not.toHaveBeenCalled()

    rerender(<ReadyToAdd {...props} writesTo={OWNED} />)
    expect(button).toBeEnabled()
    expect(screen.queryByText(DESTINATION_WAIT)).not.toBeInTheDocument()
    await user.click(button)
    expect(approve).toHaveBeenCalledTimes(1)
  })

  it('lists each lot as a row with its thumbnail and what it adds', () => {
    setup()
    const row = screen.getByRole('checkbox', { name: 'Packet B' }).closest('label')!
    expect(row.querySelector('[data-thumb]')).not.toBeNull()
    expect(row).toHaveTextContent('10 pcs')
    expect(screen.getByRole('region', { name: 'Lots to include' }).parentElement).toHaveAttribute(
      'data-columns',
      'two',
    )
  })

  it('names a lot’s location only when it differs from the batch default', () => {
    setup()

    const row = (name: string) => screen.getByRole('checkbox', { name }).closest('label')!

    expect(row('Packet A')).not.toHaveTextContent('Bin 43')
    expect(row('Packet B')).not.toHaveTextContent('Bin 43')
    expect(row('Packet C')).toHaveTextContent('10 pcs · Bench bin B3')
  })

  it('without a batch default, every lot names its location', () => {
    const { props, rerender } = setup()
    const noDefault = {
      ...batch,
      defaults: { location: { mode: 'clear' } },
    } as unknown as CaptureSnapshotDto
    rerender(<ReadyToAdd {...props} batch={noDefault} />)
    expect(screen.getByRole('checkbox', { name: 'Packet A' }).closest('label')).toHaveTextContent(
      '10 pcs · Bin 43',
    )
  })

  it('keeps the lots beside the Tree, and unticking a lot marks its stock item at once', async () => {
    const user = userEvent.setup()
    const { prepareLots } = setup()
    await user.click(await screen.findByRole('button', { name: 'Tree' }))
    const lotsPane = screen.getByRole('region', { name: 'Lots to include' })
    expect(lotsPane.parentElement).toHaveAttribute('data-view', 'tree')
    const tree = screen.getByRole('tree', { name: 'By category' })
    expect(within(tree).getByRole('treeitem', { name: /Packet A · 10/ })).toHaveTextContent('New')

    await user.click(screen.getByRole('checkbox', { name: 'Packet A' }))
    expect(prepareLots).toHaveBeenCalledWith([lots[1], lots[2]], {})
    // The lot list stays beside the tree, which shows the untick before the new preparation.
    expect(lotsPane).toBeVisible()
    const stock = within(tree).getByRole('treeitem', { name: /Packet A/ })
    expect(stock).toHaveTextContent('Not ticked')
    expect(stock).toHaveAttribute('data-dimmed', 'true')
    expect(within(stock).getByRole('link', { name: /^Review Packet A/ })).toBeVisible()
  })

  it('unticking a lot prepares the rest, and approval waits for that preparation', async () => {
    const user = userEvent.setup()
    const { prepareLots, props, rerender } = setup()
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Approve 3 lots and add to InvenTree' }),
      ).toBeEnabled(),
    )

    await user.click(screen.getByRole('checkbox', { name: 'Packet B' }))
    expect(prepareLots).toHaveBeenCalledWith([lots[0], lots[2]], {})

    // While the new preparation is made, the shown one is no longer the operator's choice.
    rerender(<ReadyToAdd {...props} busy />)
    expect(screen.getByRole('button', { name: /Approve 2 lots/ })).toBeDisabled()
    const next = preview([lots[0], lots[2]], 51)
    rerender(
      <ReadyToAdd
        {...props}
        preview={next}
        pinnedPreparationId={next.id}
        workspace={workspace([next])}
      />,
    )
    // The new preparation's records are read before it can be approved.
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'Approve 2 lots and add to InvenTree' }),
      ).toBeEnabled(),
    )
    expect(screen.getByRole('checkbox', { name: 'Packet B' })).not.toBeChecked()
  })

  it('before anything is prepared, the ticked lots are the ones prepared', async () => {
    const user = userEvent.setup()
    const { prepareLots } = setup({ shown: null })
    await user.click(screen.getByRole('checkbox', { name: 'Packet B' }))
    expect(screen.getByRole('checkbox', { name: 'Packet B' })).not.toBeChecked()
    expect(prepareLots).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Show what will change' }))
    expect(prepareLots).toHaveBeenCalledWith([lots[0], lots[2]], {})
  })

  it('groups left-out lots by reason, with a count and a link to review them', () => {
    const { props, rerender } = setup({ shown: null })
    const unreviewed = {
      ...props.workspace,
      lots: props.workspace.lots.map((lot) =>
        lot.lot_id === lots[0] ? lot : { ...lot, reviewed: false },
      ),
    } as ManualWorkspaceDto
    rerender(<ReadyToAdd {...props} workspace={unreviewed} />)
    const group = screen.getByText('Not reviewed').closest('li')!
    expect(group).toHaveTextContent('2 lots')
    expect(within(group).getByRole('link', { name: 'Review them' })).toHaveAttribute(
      'href',
      expect.stringContaining('filter=needs_review'),
    )
  })

  it('a ticked lot that stops being ready drops out of the ticks', async () => {
    const user = userEvent.setup()
    const { prepareLots, props, rerender } = setup({ shown: null })
    await user.click(screen.getByRole('checkbox', { name: 'Packet B' }))
    const changed = {
      ...props.workspace,
      lots: props.workspace.lots.map((lot) =>
        lot.lot_id === lots[2]
          ? {
              ...lot,
              issues: [
                {
                  code: 'changed_after_review',
                  message: 'Changed',
                  lot_id: lot.lot_id,
                  run_id: null,
                },
              ],
            }
          : lot,
      ),
    } as ManualWorkspaceDto
    rerender(<ReadyToAdd {...props} workspace={changed} />)
    expect(screen.queryByRole('checkbox', { name: 'Packet C' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Show what will change' }))
    expect(prepareLots).toHaveBeenCalledWith([lots[0]], {})
  })

  it('the same lots can be prepared again when the shown preparation is no longer current', async () => {
    const user = userEvent.setup()
    const { prepareLots } = setup({ current: [] })
    await user.click(screen.getByRole('button', { name: 'Show what will change' }))
    expect(prepareLots).toHaveBeenCalledWith(lots, {})
  })

  it('a stale preparation’s lot that changed since review is neither ticked nor prepared again', async () => {
    const user = userEvent.setup()
    const shown = preview(lots)
    const changed = {
      ...workspace([]),
      lots: lots.map((lot) => ({
        lot_id: lot,
        reviewed: true,
        issues:
          lot === lots[1]
            ? [
                {
                  code: 'changed_after_review',
                  message: 'Changed since review',
                  lot_id: lot,
                  run_id: null,
                },
              ]
            : [],
      })),
    } as unknown as ManualWorkspaceDto
    const prepareLots = vi.fn()
    render(
      <ReadyToAdd
        batch={batch}
        workspace={changed}
        preview={shown}
        pinnedPreparationId={shown.id}
        busy={false}
        choose={vi.fn()}
        prepareLots={prepareLots}
        approve={vi.fn()}
      />,
    )
    expect(screen.queryByRole('checkbox', { name: 'Packet B' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Review it' }).closest('li')).toHaveTextContent(
      'Packet B',
    )
    await user.click(screen.getByRole('button', { name: 'Show what will change' }))
    expect(prepareLots).toHaveBeenCalledWith([lots[0], lots[2]], {})
  })

  it('a preparation that is no longer current cannot be approved', () => {
    setup({ current: [] })
    expect(screen.getByText(/This preparation can’t be approved here/)).toBeVisible()
    expect(screen.getByRole('button', { name: /Approve 3 lots/ })).toBeDisabled()
  })

  it('By type counts every record, matching the approve summary, and links to Review', async () => {
    setup()
    const footer = screen.getByRole('region', { name: 'Approve' })
    await waitFor(() => expect(footer).toHaveTextContent('3 new · 1 update'))
    expect(within(footer).getByText('Test InvenTree')).toBeVisible()
    expect(screen.getByRole('region', { name: 'Stock items, 1' })).toBeVisible()
    expect(
      screen.getByRole('region', { name: 'Changes to existing records, 1' }),
    ).toHaveTextContent('S-47 · DigiKey')
    expect(screen.getByRole('region', { name: 'Parts, 1' })).toHaveTextContent(
      'Through-hole · Tags: SMD',
    )
    expect(screen.getByRole('link', { name: 'Packet A · 10' })).toHaveAttribute(
      'href',
      `#${batch.id}/review/lots/${lots[0]}`,
    )
  })

  it('the tree counts its changes, expands or collapses all, and can show only changes', async () => {
    const user = userEvent.setup()
    setup({
      tree: [
        ...treeNodes,
        node({ key: 'category:82', kind: 'category', label: 'Capacitors', state: 'exists' }),
      ],
    })
    await user.click(await screen.findByRole('button', { name: 'Tree' }))
    const counts = screen.getByRole('group', { name: 'Tree counts' })
    expect(counts).toHaveTextContent('3 new')
    expect(counts).toHaveTextContent('1 update')
    expect(counts).toHaveTextContent('2 existing')
    const tree = screen.getByRole('tree', { name: 'By category' })

    const items = () => within(tree).getAllByRole('treeitem')

    expect(items()[1]).toHaveTextContent(/^.?part/i)

    await user.click(screen.getByRole('button', { name: 'Collapse all' }))
    expect(items()).toHaveLength(2)
    expect(items()[0]).toHaveTextContent('3 new · 1 update')
    await user.click(screen.getByRole('button', { name: 'Expand all' }))
    expect(items()).toHaveLength(6)

    await user.click(screen.getByRole('checkbox', { name: 'Only changes' }))
    expect(items()).toHaveLength(5)
    expect(tree).not.toHaveTextContent('Capacitors')
  })

  it('the tree keeps an unticked lot with its reason, and an update says what it changes', async () => {
    const user = userEvent.setup()
    const left = id(990)
    setup({
      tree: [
        ...treeNodes,
        node({
          key: 'part:pk:42',
          kind: 'part',
          label: 'CAP 100nF',
          state: 'update',
          changes: [{ field: 'Image', before: null, after: 'CAP photo.jpg' }],
        }),
        node({
          key: `unticked:${left}`,
          kind: 'stock_item',
          label: 'Packet B',
          state: 'not_ticked',
          detail: 'Changed since review',
          parent_key: 'part:p',
          lot_id: left,
        }),
      ],
    })
    // By type lists the change on the update and leaves the unticked lot out.
    const updates = await screen.findByRole('region', { name: 'Changes to existing records, 2' })
    expect(updates).toHaveTextContent('Adds Image: CAP photo.jpg')
    expect(screen.getByRole('region', { name: 'Stock items, 1' })).not.toHaveTextContent('Packet B')

    await user.click(screen.getByRole('button', { name: 'Tree' }))
    const tree = screen.getByRole('tree', { name: 'By category' })
    const row = within(tree).getByRole('treeitem', { name: /Packet B/ })
    expect(row).toHaveTextContent('Not ticked')
    expect(row).toHaveTextContent('Changed since review')
    expect(row).toHaveAttribute('data-dimmed', 'true')
    expect(within(row).getByRole('link', { name: 'Review Packet B' })).toHaveAttribute(
      'href',
      `#${batch.id}/review/lots/${left}`,
    )
    expect(within(tree).getByRole('treeitem', { name: /CAP 100nF/ })).toHaveTextContent(
      'Adds Image: CAP photo.jpg',
    )
    // Leaving a lot out changes nothing in InvenTree.
    await user.click(screen.getByRole('checkbox', { name: 'Only changes' }))
    expect(within(tree).queryByRole('treeitem', { name: /Packet B/ })).toBeNull()
  })

  it('the tree follows the WAI-ARIA keyboard pattern and states each node in text', async () => {
    const user = userEvent.setup()
    setup()
    await user.click(await screen.findByRole('button', { name: 'Tree' }))
    const tree = screen.getByRole('tree', { name: 'By category' })

    const items = () => within(tree).getAllByRole('treeitem')

    expect(items().map((item) => item.textContent)).toEqual([
      expect.stringMatching(/Resistors.*Exists/),
      expect.stringMatching(/New resistor.*New/),
      expect.stringMatching(/Resistance: 4.7 kΩ.*New/),
      expect.stringMatching(/S-47 · DigiKey.*Update/),
      expect.stringMatching(/Packet A · 10 · No location.*New/),
    ])
    expect(items()[1]).toHaveAttribute('aria-posinset', '1')
    expect(items()[2]).toHaveAttribute('aria-setsize', '3')
    expect(items()[4]).toHaveAttribute('aria-posinset', '3')
    items()[0].focus()
    await user.keyboard('{ArrowDown}')
    expect(items()[1]).toHaveFocus()
    await user.keyboard('{ArrowLeft}')
    expect(items()[1]).toHaveAttribute('aria-expanded', 'false')
    expect(items()).toHaveLength(2)
    await user.keyboard('{ArrowLeft}')
    expect(items()[0]).toHaveFocus()
    await user.keyboard('{End}')
    expect(items()[1]).toHaveFocus()
    await user.keyboard('{ArrowRight}')
    expect(items()).toHaveLength(5)
    await user.keyboard('{ArrowRight}')
    expect(items()[2]).toHaveFocus()
    await user.keyboard('{Home}')
    expect(items()[0]).toHaveFocus()
    expect(items().filter((item) => item.tabIndex === 0)).toHaveLength(1)

    await user.click(screen.getByRole('button', { name: 'Location' }))
    expect(screen.getByRole('tree', { name: 'By location' })).toHaveTextContent('No location')
  })

  it('counts and By type follow the ticks the Tree shows, before the lots are prepared again', async () => {
    const user = userEvent.setup()
    const { prepareLots } = setup()
    const footer = screen.getByRole('region', { name: 'Approve' })
    await waitFor(() => expect(footer).toHaveTextContent('3 new · 1 update'))
    expect(screen.getByRole('region', { name: 'Stock items, 1' })).toBeVisible()

    await user.click(screen.getByRole('checkbox', { name: 'Packet A' }))
    // Packet A's stock and the new Part only it uses are left out of every count.
    expect(footer).toHaveTextContent('0 new · 0 update')
    expect(screen.getByText(/0 new · 0 update to InvenTree/)).toBeVisible()
    expect(screen.queryByRole('region', { name: /^Stock items/ })).not.toBeInTheDocument()
    expect(prepareLots).toHaveBeenCalled()
  })

  it('leaves out of the counts the records only an unticked lot uses', async () => {
    const user = userEvent.setup()
    setup({
      tree: [
        ...treeNodes.map((value) =>
          value.kind === 'stock_item' ? { ...value, location_key: 'location:new:b3' } : value,
        ),
        node({ key: 'location:new:b3', kind: 'location', label: 'Bench bin B3' }),
        node({
          key: `stock:${lots[1]}`,
          kind: 'stock_item',
          label: 'Packet B · 10',
          parent_key: 'part:pk:29',
          lot_id: lots[1],
        }),
        node({ key: 'part:pk:29', kind: 'part', label: 'Existing resistor', state: 'exists' }),
      ],
    })
    const footer = screen.getByRole('region', { name: 'Approve' })
    await waitFor(() => expect(footer).toHaveTextContent('5 new · 1 update'))

    await user.click(screen.getByRole('checkbox', { name: 'Packet A' }))
    // The new Part, its parameter, its supplier part and the new location serve only Packet A.
    expect(footer).toHaveTextContent('1 new · 0 update')
    expect(
      screen.getByRole('button', { name: 'Approve 2 lots and add to InvenTree' }),
    ).toBeDisabled()
    await user.click(screen.getByRole('button', { name: 'Tree' }))
    const tree = screen.getByRole('tree', { name: 'By category' })
    expect(within(tree).getByRole('treeitem', { name: /New resistor/ })).toHaveTextContent(
      'Not ticked',
    )
    expect(within(tree).getByRole('treeitem', { name: /Existing resistor/ })).toHaveTextContent(
      'Exists',
    )
  })

  it('leaves out a record whose other lot the preparation already left out', async () => {
    const user = userEvent.setup()
    const left = id(990)
    setup({
      tree: [
        ...treeNodes,
        node({
          key: `unticked:${left}`,
          kind: 'stock_item',
          label: 'Packet Z',
          state: 'not_ticked',
          detail: 'Changed since review',
          parent_key: 'part:p',
          lot_id: left,
        }),
      ],
    })
    const footer = screen.getByRole('region', { name: 'Approve' })
    await waitFor(() => expect(footer).toHaveTextContent('3 new · 1 update'))

    await user.click(screen.getByRole('checkbox', { name: 'Packet A' }))
    // Packet Z makes nothing, so the new Part serves only the unticked Packet A.
    expect(footer).toHaveTextContent('0 new · 0 update')
  })

  it('flags unticked lots shown as Not ticked while no preparation matches them', async () => {
    const user = userEvent.setup()
    const { props, rerender } = setup()
    await user.click(await screen.findByRole('button', { name: 'Tree' }))
    await user.click(screen.getByRole('checkbox', { name: 'Packet A' }))
    // The preparation failed: busy ends with the old preparation still shown.
    rerender(<ReadyToAdd {...props} busy />)
    rerender(<ReadyToAdd {...props} />)
    expect(screen.getByRole('status')).toHaveTextContent(
      'Lots you unticked show as Not ticked, but they aren’t prepared without them yet.',
    )
    expect(screen.getByRole('button', { name: /^Approve/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Show what will change' })).toBeEnabled()
  })

  it('a stock item’s row says every detail it is added with, By type and in the tree', async () => {
    const user = userEvent.setup()
    const stock_details = {
      batch: '8231',
      packaging: 'Tube, sealed',
      tags: ['NOS'],
      not_set: ['price' as const],
    }
    setup({
      tree: treeNodes.map((item) =>
        item.kind === 'stock_item' ? { ...item, stock_details } : item,
      ),
    })
    const details = [
      'Stock batch · 8231',
      'Packaging · Tube, sealed',
      'Tags · NOS',
      'Not set · Unit price',
    ]
    expect(await screen.findByRole('region', { name: 'Stock items, 1' })).toHaveTextContent(
      details.join(' · '),
    )

    await user.click(screen.getByRole('button', { name: 'Tree' }))
    const row = screen.getByRole('treeitem', { name: /Packet A/ })
    for (const detail of details) {
      expect(within(row).getByText(detail)).toBeVisible()
    }

    // An unticked lot's stock isn't added, so its details aren't either.
    await user.click(screen.getByRole('checkbox', { name: 'Packet A' }))
    expect(screen.getByRole('treeitem', { name: /Packet A/ })).not.toHaveTextContent('8231')
  })

  it('without a tree, a stock item keeps its details from the preview', async () => {
    const shown = preview(lots)
    shown.effects[0] = { ...shown.effects[0], stock_details: { batch: '8231' } }
    setup({ shown, tree: null })
    expect(await screen.findByText(/The full list isn’t available/)).toBeVisible()
    expect(screen.getByRole('region', { name: 'Stock items, 3' })).toHaveTextContent(
      'Stock batch · 8231',
    )
  })

  it('without a tree, By type still shows stock, Parts and locations from the preview', async () => {
    setup({ tree: null })
    expect(await screen.findByText(/The full list isn’t available/)).toBeVisible()
    expect(screen.queryByRole('button', { name: 'Tree' })).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Stock items, 3' })).toBeVisible()
    expect(screen.getByRole('region', { name: 'Parts, 1' })).toHaveTextContent('Existing resistor')
  })

  it('reads every record behind a skeleton below the records the preparation names', async () => {
    const { props } = setup()
    cleanup()
    const tree = deferred<PreparationTreeDto>()
    render(<ReadyToAdd {...props} readTree={vi.fn(() => tree.promise)} />)

    expect(screen.queryByText(/Reading every record/)).not.toBeInTheDocument()
    expect(screen.getByText('Loading')).toHaveAttribute('role', 'status')
    await act(async () => {
      tree.resolve({
        preparation_id: props.preview!.id,
        plan_version: 'bench-effects-plan/5',
        nodes: treeNodes,
        complete: true,
      })
      await tree.promise
    })
    await waitFor(() => expect(screen.queryByText('Loading')).not.toBeInTheDocument())
  })
  it('approval waits until every change the preparation makes is listed', async () => {
    const { props } = setup()
    cleanup()
    const tree = deferred<PreparationTreeDto>()
    render(<ReadyToAdd {...props} readTree={vi.fn(() => tree.promise)} />)
    const approve = screen.getByRole('button', { name: 'Approve 3 lots and add to InvenTree' })
    // The preview alone shows only stock, Parts and locations, so it is never approved.
    expect(approve).toBeDisabled()
    await act(async () => {
      tree.resolve({
        preparation_id: props.preview!.id,
        plan_version: 'bench-effects-plan/5',
        nodes: treeNodes,
        complete: true,
      })
      await tree.promise
    })
    await waitFor(() => expect(approve).toBeEnabled())
  })

  it('a preparation with changes the page can’t show can’t be approved', async () => {
    setup({ complete: false })
    expect(
      await screen.findByText(/makes changes this page can’t show, so it can’t be approved/),
    ).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Approve 3 lots and add to InvenTree' }),
    ).toBeDisabled()
  })

  it('without a tree, approval stays disabled', async () => {
    setup({ tree: null })
    expect(await screen.findByText(/Approval waits until every change can be shown/)).toBeVisible()
    expect(
      screen.getByRole('button', { name: 'Approve 3 lots and add to InvenTree' }),
    ).toBeDisabled()
  })
})

describe('ReadyToAdd for new catalogue records', () => {
  function show() {
    render(
      <ReadyToAdd
        batch={catalogueBatch}
        workspace={
          {
            lots: [{ lot_id: LOT, reviewed: true, issues: [] }],
            preparations: [cataloguePreview],
          } as unknown as ManualWorkspaceDto
        }
        preview={cataloguePreview}
        busy={false}
        choose={vi.fn()}
        prepareLots={vi.fn()}
        approve={vi.fn()}
        readTree={async () => ({
          preparation_id: cataloguePreview.id,
          plan_version: 'bench-effects-plan/5',
          nodes: catalogueNodes,
          complete: true,
        })}
        writesTo={OWNED}
      />,
    )
  }

  const recordHref = (type: string, draftId: string) =>
    `#${BATCH_ID}/review/records/${type}/${encodeURIComponent(`draft:${draftId}`)}`

  it('By type lists each kind, linked to its draft in Review', async () => {
    show()
    const categories = await screen.findByRole('region', { name: 'Categories, 3' })
    expect(categories).toHaveTextContent('Under Memory (new)')
    expect(within(categories).getByRole('link', { name: 'Memory' })).toHaveAttribute(
      'href',
      recordHref('category', DRAFTS.memory),
    )
    // The category InvenTree has is no draft of this batch.
    expect(
      within(categories).queryByRole('link', { name: 'Integrated circuits' }),
    ).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Parameter templates, 3' })).toHaveTextContent(
      'Choices: Commercial, Industrial, Military',
    )
    const links = screen.getByRole('region', { name: 'Template links, 4' })
    expect(links).toHaveTextContent('Its category is new too')
    expect(within(links).getByRole('link', { name: 'Supply voltage in EPROM' })).toHaveAttribute(
      'href',
      recordHref('parameter_template', DRAFTS.supplyLink),
    )
    expect(document.body).not.toHaveTextContent(DRAFTS.supplyLink)
  })

  it('a name InvenTree has in another case is noted on its row, and approval isn’t held', async () => {
    show()
    const companies = await screen.findByRole('region', { name: 'Companies, 2' })
    expect(companies).toHaveTextContent('InvenTree already has “Seeq”, which differs only in case')
    expect(screen.getByRole('button', { name: 'Approve 1 lot and add to InvenTree' })).toBeEnabled()
  })

  it('the tree nests new categories and lists new templates and companies after them', async () => {
    show()
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Tree' }))
    const tree = screen.getByRole('tree', { name: 'By category' })
    expect(within(tree).getByRole('treeitem', { name: /^CategoryMemory/ })).toHaveAttribute(
      'aria-level',
      '2',
    )
    expect(within(tree).getByRole('treeitem', { name: /^CategoryEPROM/ })).toHaveAttribute(
      'aria-level',
      '3',
    )
    for (const name of [
      /^Parameter templateWindowed.*Checkbox/,
      /^CompanySEEQ.*differs only in case/,
    ]) {
      expect(within(tree).getByRole('treeitem', { name })).toHaveAttribute('aria-level', '1')
    }
  })
})

describe('ReadyToAdd for changes to an existing Part', () => {
  it('lists each new value beside the old, and each company part, linked to the Part', async () => {
    render(
      <ReadyToAdd
        batch={partBatch}
        workspace={
          {
            lots: [{ lot_id: PART_LOT, reviewed: true, issues: [] }],
            preparations: [partPreview],
          } as unknown as ManualWorkspaceDto
        }
        preview={partPreview}
        busy={false}
        choose={vi.fn()}
        prepareLots={vi.fn()}
        approve={vi.fn()}
        readTree={async () => ({
          preparation_id: partPreview.id,
          plan_version: 'bench-effects-plan/5',
          nodes: partNodes,
          complete: true,
        })}
        writesTo={OWNED}
      />,
    )
    const updates = await screen.findByRole('region', { name: 'Changes to existing records, 2' })

    const rows = (region: HTMLElement) =>
      within(region)
        .getAllByRole('listitem')
        .map((item) => item.textContent)

    expect(rows(updates)).toEqual([
      expect.stringMatching(/UpdateTolerance5% → 1% · on RES-0144$/),
      expect.stringMatching(/UpdateParameter 212Commercial → Military · on RES-0144$/),
    ])
    const makers = screen.getByRole('region', { name: 'Manufacturer parts, 1' })
    const suppliers = screen.getByRole('region', { name: 'Supplier parts, 1' })
    const links = [
      within(updates).getByRole('link', { name: 'Tolerance' }),
      within(makers).getByRole('link', { name: 'RC0603 · Yageo' }),
      within(suppliers).getByRole('link', { name: '603-RC0603 · Mouser' }),
    ]
    for (const link of links) {
      expect(link).toHaveAttribute('href', `#${PART_BATCH}/review/records/part/${PART}`)
    }
    expect(rows(makers)).toEqual([expect.stringMatching(/NewRC0603 · Yageoon RES-0144$/)])
    expect(rows(suppliers)).toEqual([expect.stringMatching(/New603-RC0603 · Mouseron RES-0144$/)])
    expect(screen.queryByText(/none →/)).toBeNull()
    // Each change is counted once: three new records, two values.
    expect(screen.getAllByText(/^3 new · 2 update/)).not.toHaveLength(0)
    await userEvent.click(screen.getByRole('button', { name: 'Tree' }))
    const part = screen.getByRole('treeitem', { name: /^PartRES-0144/ })
    expect(part).toHaveTextContent(/PartRES-0144✓Exists$/)
    expect(screen.getByRole('treeitem', { name: /^ParameterTolerance/ })).toHaveTextContent(
      'ParameterTolerance5% → 1%',
    )
    expect(screen.getByRole('button', { name: 'Approve 1 lot and add to InvenTree' })).toBeEnabled()
  })
})
