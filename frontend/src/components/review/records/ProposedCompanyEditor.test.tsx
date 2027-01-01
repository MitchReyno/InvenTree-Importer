import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type {
  BatchRecordDto,
  CaptureObservationDto,
  CaptureSnapshotDto,
} from '@invimport/contracts'
import { deferred } from '#/test/deferred'
import { listedOptions, picker, pickOption } from '#/test/picker'
import { batch, entry, id, partA, partB, ref } from '#/test/records-stage'
import { DRAFT_SUPPLIER, withNewSupplier } from '#/test/existing-part'
import {
  maker as inInvenTree,
  observationOf,
  renderGaining,
  unanswered,
} from '#/test/inventree-picks'
import { render } from '#/test/render'
import type { Save } from './draft'
import { ProposedCompanyEditor } from './ProposedCompanyEditor'

type Proposed = NonNullable<BatchRecordDto['proposed']>

/** Part B has no manufacturer, and Part A here no supplier, so each can be proposed one. */
const open = {
  ...batch,
  parts: batch.parts.map((part) =>
    part.id === partA && part.choice.mode === 'create'
      ? { ...part, choice: { ...part.choice, spec: { ...part.choice.spec, supplier: null } } }
      : part,
  ),
} as CaptureSnapshotDto

const maker: Proposed = {
  role: 'manufacturer',
  name: 'Kemet',
  reason: 'Printed on the reel',
  number: 'C0805',
  likely: null,
}
const supplier: Proposed = {
  role: 'supplier',
  name: 'Digi Key',
  reason: null,
  number: 'DK-1',
  likely: {
    reference: ref(911, 'company'),
    label: 'DigiKey',
    why: 'Same name without the space',
  },
}

function show(
  proposed: Proposed,
  shown = open,
  partIds = [proposed.role === 'supplier' ? partA : partB],
) {
  const save = vi.fn<Save>(async () => true)
  render(editor(proposed, shown, partIds, save))

  return save
}

function editor(
  proposed: Proposed,
  shown: CaptureSnapshotDto,
  partIds: string[],
  save: Save,
  report: (dirty: boolean) => void = vi.fn(),
) {
  return (
    <ProposedCompanyEditor
      batch={shown}
      record={entry({
        key: `company:proposed:${proposed.role}`,
        type: 'company',
        label: proposed.name,
        state: 'choose',
        part_ids: partIds,
      })}
      proposed={proposed}
      save={save}
      disabled={false}
      report={report}
    />
  )
}

const button = (name: string | RegExp) => screen.queryByRole('button', { name })

/** Named with its ID, since two companies can share a name. */
const useDigiKey = () => button(`Use DigiKey (#${supplier.likely!.reference.pk})`)

test('the likely match becomes the Part’s supplier, with the proposed SKU', async () => {
  const save = show(supplier)
  expect(screen.getByText(/^Sets the supplier of .* with SKU DK-1\.$/)).toBeVisible()
  expect(screen.getByText(/No reason was given/)).toBeVisible()
  await userEvent.click(useDigiKey()!)
  expect(save.mock.calls).toEqual([
    [
      {
        kind: 'record',
        target: { kind: 'supplier_part', part_subject_id: partA },
        operation: { op: 'set_sku', company: ref(911, 'company'), sku: 'DK-1', base: null },
      },
    ],
  ])
})

test('another observed company of that role can be used instead', async () => {
  const save = show(maker)
  expect(screen.getByText(/^Sets the manufacturer of .* with part number C0805\.$/)).toBeVisible()
  expect(screen.queryByText(/was proposed, so set/)).toBeNull()
  expect(button('Use this manufacturer')).toBeDisabled()
  await userEvent.click(picker('Use another manufacturer'))
  expect(listedOptions()).toEqual(['Not chosen', 'Yageo (#12)', 'Vishay (#601)'])
  await userEvent.keyboard('{Escape}')
  await pickOption(userEvent.setup(), 'Use another manufacturer', 'Vishay (#601)')
  await userEvent.click(button('Use this manufacturer')!)
  expect(save.mock.calls).toEqual([
    [
      {
        kind: 'record',
        target: { kind: 'manufacturer_part', part_subject_id: partB },
        operation: { op: 'set_mpn', company: ref(910, 'company'), mpn: 'C0805', base: null },
      },
    ],
  ])
})

test('where catalogue records can be created, a new manufacturer is drafted with the change', async () => {
  const save = show({ ...maker, can_create: true })
  expect(screen.getByText(/kept with this batch as a draft until it is created/)).toBeVisible()
  await userEvent.click(button('Create Kemet as a new manufacturer')!)
  const [[change]] = save.mock.calls
  expect(change).toMatchObject({
    kind: 'catalogue_draft',
    op: 'create',
    drafts: [{ kind: 'manufacturer', value: { name: 'Kemet' } }],
    then: { operation: { op: 'set_mpn', mpn: 'C0805', base: null } },
  })
})

test('one the batch already drafts is used, not drafted twice', async () => {
  const draft = { draft_id: id(950), kind: 'manufacturer', value: { name: 'Kemet' } }
  const save = show({ ...maker, can_create: true }, {
    ...open,
    catalogue_drafts: [draft],
  } as unknown as CaptureSnapshotDto)
  expect(
    screen.getByText(/already drafts Kemet \(new\), so the Part uses that draft/),
  ).toBeVisible()
  await userEvent.click(button('Use Kemet (new) as the manufacturer')!)
  expect(save.mock.calls).toEqual([
    [
      {
        kind: 'record',
        target: { kind: 'manufacturer_part', part_subject_id: partB },
        operation: {
          op: 'set_mpn',
          company: { draft_id: id(950), kind: 'manufacturer' },
          mpn: 'C0805',
          base: null,
        },
      },
    ],
  ])
})

test('a name already new as a supplier isn’t drafted again, and says why', () => {
  show({ ...maker, can_create: true }, {
    ...open,
    reference_drafts: [{ draft_id: id(951), kind: 'company', value: { name: 'Kemet' } }],
  } as unknown as CaptureSnapshotDto)
  expect(button(/^Create /)).toBeNull()
  expect(screen.getByText(/can’t share a name/)).toBeVisible()
})

test('the batch’s new supplier can be used instead', async () => {
  const save = show(supplier, {
    ...open,
    settings_intent: withNewSupplier().settings_intent,
    reference_drafts: withNewSupplier().reference_drafts,
  })
  await pickOption(userEvent.setup(), 'Use another supplier', 'Rockby (new)')
  await userEvent.click(button('Use this supplier')!)
  expect(save.mock.calls).toEqual([
    [
      {
        kind: 'record',
        target: { kind: 'supplier_part', part_subject_id: partA },
        operation: { op: 'set_sku', company: DRAFT_SUPPLIER, sku: 'DK-1', base: null },
      },
    ],
  ])
})

test('elsewhere creating one is said to be unsupported', () => {
  show(maker)
  expect(button(/^Create /)).toBeNull()
  expect(screen.getByText('Creating a new manufacturer is not supported yet.')).toBeVisible()
})

test('with no number proposed, the company is set on the Part instead', () => {
  show({ ...supplier, number: null })
  expect(screen.getByText(/^No SKU was proposed, so set the supplier on the Part/)).toBeVisible()
  expect(screen.getByText(/^Sets the supplier of .* to the chosen company\.$/)).toBeVisible()
  expect(useDigiKey()).toBeDisabled()
  expect(picker('Use another supplier')).toBeDisabled()
})

test('a Part no longer being created takes nothing', () => {
  show(supplier, open, [id(12)])
  expect(screen.getByText('The Part it was proposed for is no longer being created.')).toBeVisible()
  expect(useDigiKey()).toBeDisabled()
})

test('a manufacturer found in InvenTree becomes the Part’s, with the proposed number', async () => {
  const save = vi.fn<Save>(async () => true)
  const { user } = renderGaining((shown) => editor(maker, shown, [partB], save), {
    batch: open,
    inventree: [inInvenTree('701', 'KEMET Electronics')],
  })
  await pickOption(user, 'Use another manufacturer', 'KEMET Electronics (#701)')
  await user.click(button('Use this manufacturer')!)
  expect(save.mock.calls[0]?.[0]).toMatchObject({
    operation: { op: 'set_mpn', company: { model: 'company', pk: '701' }, mpn: 'C0805' },
  })
})

test('the likely match and a new company wait while another is being read', async () => {
  const proposed: Proposed = {
    ...maker,
    name: 'Vishay Dale',
    can_create: true,
    likely: {
      reference: ref(910, 'company'),
      label: 'Vishay',
      why: 'One name contains the other',
    },
  }
  const { user } = renderGaining((shown) => editor(proposed, shown, [partB], vi.fn()), {
    batch: open,
    inventree: [inInvenTree('701', 'KEMET Electronics')],
    read: unanswered,
  })
  expect(button('Use Vishay (#601)')).toBeEnabled()
  await pickOption(user, 'Use another manufacturer', 'KEMET Electronics (#701)')
  expect(button('Use Vishay (#601)')).toBeDisabled()
  expect(button('Create Vishay Dale as a new manufacturer')).toBeDisabled()
  expect(button('Use this manufacturer')).toBeDisabled()
})

test('another company is unsaved from the pick until it is used, or can’t be read', async () => {
  const report = vi.fn()
  const answers = [
    deferred<CaptureObservationDto | null>(),
    deferred<CaptureObservationDto | null>(),
  ]
  const reads = [...answers]
  const kemet = inInvenTree('701', 'KEMET Electronics')
  const { user } = renderGaining(
    (shown) => editor(maker, shown, [partB], async () => true, report),
    { batch: open, inventree: [kemet], read: () => reads.shift()!.promise },
  )

  const pick = () => pickOption(user, 'Use another manufacturer', 'KEMET Electronics (#701)')

  await pick()
  expect(report).toHaveBeenLastCalledWith(true)
  await act(async () => answers[0]!.resolve(null))
  expect(report).toHaveBeenLastCalledWith(false)
  await pick()
  await act(async () => answers[1]!.resolve(observationOf(kemet, open)))
  expect(report).toHaveBeenLastCalledWith(true)
  await user.click(button('Use this manufacturer')!)
  expect(report).toHaveBeenLastCalledWith(false)
})
