import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type {
  BatchRecordDto,
  CaptureObservationDto,
  CaptureSnapshotDto,
} from '@invimport/contracts'
import { deferred } from '#/test/deferred'
import { listedOptions, picker, pickerText, pickOption } from '#/test/picker'
import {
  chooses,
  draftedRecord,
  entry,
  id,
  partA,
  readBatch,
  ref,
  withDrafts,
} from '#/test/records-stage'
import { DRAFT_SUPPLIER, withNewSupplier } from '#/test/existing-part'
import { maker as inInvenTree, observationOf, unanswered } from '#/test/inventree-picks'
import { drawLive } from '#/test/live-batch'
import { partSourcing } from '#/edits/part-sourcing'
import { specOf } from '#/records/model'
import { ProposedCompanyEditor } from './ProposedCompanyEditor'

type Proposed = NonNullable<BatchRecordDto['proposed']>

/** Part A with neither a manufacturer nor a supplier, so it can be proposed each. */
const open = chooses(readBatch, partA, {
  mode: 'create',
  spec: { ...specOf(readBatch, partA)!, manufacturer: null, supplier: null },
})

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
  start = open,
  partIds = [partA],
  inventree?: Parameters<typeof drawLive>[2],
) {
  const report = vi.fn()
  let now = proposed
  const page = drawLive(
    (batch, save) => (
      <ProposedCompanyEditor
        batch={batch}
        record={entry({
          key: `company:proposed:${proposed.role}`,
          type: 'company',
          label: proposed.name,
          state: 'choose',
          part_ids: partIds,
        })}
        proposed={now}
        save={save}
        disabled={false}
        report={report}
      />
    ),
    start,
    inventree,
  )
  return {
    ...page,
    report,
    user: userEvent.setup(),
    /** An agent's later result, which another client's edit of the batch brings in. */
    proposes: (next: Partial<Proposed>) => {
      now = { ...now, ...next }
      page.server.unrelated()
      page.read()
    },
  }
}

const button = (name: string | RegExp) => screen.queryByRole('button', { name })

/** Named with its ID, since two companies can share a name. */
const useDigiKey = () => button(`Use DigiKey (#${supplier.likely!.reference.pk})`)

test('the likely match becomes the Part’s supplier, with the proposed SKU', async () => {
  const { changes } = show(supplier)
  expect(screen.getByText(/^Sets the supplier of .* with SKU DK-1\.$/)).toBeVisible()
  expect(screen.getByText(/No reason was given/)).toBeVisible()
  await userEvent.click(useDigiKey()!)
  expect(changes()).toEqual([
    {
      kind: 'record',
      target: { kind: 'supplier_part', part_subject_id: partA },
      operation: { op: 'set_sku', company: ref(911, 'company'), sku: 'DK-1', base: null },
    },
  ])
})

test('another observed company of that role can be used instead', async () => {
  const { changes } = show(maker)
  expect(screen.getByText(/^Sets the manufacturer of .* with part number C0805\.$/)).toBeVisible()
  expect(screen.queryByText(/was proposed, so set/)).toBeNull()
  expect(button('Use this manufacturer')).toBeDisabled()
  await userEvent.click(picker('Use another manufacturer'))
  expect(listedOptions()).toEqual(['Not chosen', 'Yageo (#12)', 'Vishay (#601)'])
  await userEvent.keyboard('{Escape}')
  await pickOption(userEvent.setup(), 'Use another manufacturer', 'Vishay (#601)')
  await userEvent.click(button('Use this manufacturer')!)
  expect(changes()).toEqual([
    {
      kind: 'record',
      target: { kind: 'manufacturer_part', part_subject_id: partA },
      operation: { op: 'set_mpn', company: ref(910, 'company'), mpn: 'C0805', base: null },
    },
  ])
})

test('where catalogue records can be created, a new manufacturer is drafted with the change', async () => {
  const { changes, lose } = show({ ...maker, can_create: true })
  // Only what is sent matters here.
  lose('lost unsaved')
  expect(screen.getByText(/kept with this batch as a draft until it is created/)).toBeVisible()
  await userEvent.click(button('Create Kemet as a new manufacturer')!)
  const [change] = changes()
  expect(change).toMatchObject({
    kind: 'catalogue_draft',
    op: 'create',
    drafts: [{ kind: 'manufacturer', value: { name: 'Kemet' } }],
    then: { operation: { op: 'set_mpn', mpn: 'C0805', base: null } },
  })
})

test('one the batch already drafts is used, not drafted twice', async () => {
  const draft = draftedRecord({
    draft_id: id(950),
    kind: 'manufacturer',
    value: { name: 'Kemet' },
  })
  const { changes } = show({ ...maker, can_create: true }, withDrafts(open, draft))
  expect(
    screen.getByText(/already drafts Kemet \(new\), so the Part uses that draft/),
  ).toBeVisible()
  await userEvent.click(button('Use Kemet (new) as the manufacturer')!)
  expect(changes()).toEqual([
    {
      kind: 'record',
      target: { kind: 'manufacturer_part', part_subject_id: partA },
      operation: {
        op: 'set_mpn',
        company: { draft_id: id(950), kind: 'manufacturer' },
        mpn: 'C0805',
        base: null,
      },
    },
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
  const { changes } = show(supplier, {
    ...open,
    settings_intent: withNewSupplier().settings_intent,
    reference_drafts: withNewSupplier().reference_drafts,
  })
  await pickOption(userEvent.setup(), 'Use another supplier', 'Rockby (new)')
  await userEvent.click(button('Use this supplier')!)
  expect(changes()).toEqual([
    {
      kind: 'record',
      target: { kind: 'supplier_part', part_subject_id: partA },
      operation: { op: 'set_sku', company: DRAFT_SUPPLIER, sku: 'DK-1', base: null },
    },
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

const kemet = inInvenTree('701', 'KEMET Electronics')

test('a manufacturer found in InvenTree becomes the Part’s, with the proposed number', async () => {
  const { changes, user } = show(maker, open, [partA], { inventree: [kemet] })
  await pickOption(user, 'Use another manufacturer', 'KEMET Electronics (#701)')
  await user.click(button('Use this manufacturer')!)
  expect(changes()).toMatchObject([
    { operation: { op: 'set_mpn', company: { model: 'company', pk: '701' }, mpn: 'C0805' } },
  ])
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
  const { user } = show(proposed, open, [partA], { inventree: [kemet], read: unanswered })
  expect(button('Use Vishay (#601)')).toBeEnabled()
  await pickOption(user, 'Use another manufacturer', 'KEMET Electronics (#701)')
  expect(button('Use Vishay (#601)')).toBeDisabled()
  expect(button('Create Vishay Dale as a new manufacturer')).toBeDisabled()
  expect(button('Use this manufacturer')).toBeDisabled()
})

test('another company is unsaved from the pick until it is used, or can’t be read', async () => {
  const answers = [
    deferred<CaptureObservationDto | null>(),
    deferred<CaptureObservationDto | null>(),
  ]
  const reads = [...answers]
  const { report, user } = show(maker, open, [partA], {
    inventree: [kemet],
    read: () => reads.shift()!.promise,
  })

  const pick = () => pickOption(user, 'Use another manufacturer', 'KEMET Electronics (#701)')

  await pick()
  expect(report).toHaveBeenLastCalledWith(true, expect.anything())
  await act(async () => answers[0]!.resolve(null))
  expect(report).toHaveBeenLastCalledWith(false)
  await pick()
  await act(async () => answers[1]!.resolve(observationOf(kemet, open)))
  expect(report).toHaveBeenLastCalledWith(true, expect.anything())
  await user.click(button('Use this manufacturer')!)
  expect(report).toHaveBeenLastCalledWith(false)
})

test('a company saved though its answer was lost is no longer unsaved once it is read', async () => {
  const { lose, read, report, user } = show(maker)
  await pickOption(user, 'Use another manufacturer', 'Vishay (#601)')
  lose()
  await user.click(button('Use this manufacturer')!)
  expect(button('Try again')).toBeEnabled()
  expect(report).toHaveBeenLastCalledWith(true, expect.anything())
  read()
  expect(button('Try again')).toBeNull()
  expect(report).toHaveBeenLastCalledWith(false)
})

test('a number proposed after the pick is the one named and saved', async () => {
  const { changes, proposes, user } = show(maker)
  await pickOption(user, 'Use another manufacturer', 'Vishay (#601)')
  proposes({ number: 'C0805-X7R' })
  expect(screen.getByText(/with part number C0805-X7R\./)).toBeVisible()
  await user.click(button('Use this manufacturer')!)
  expect(changes()).toMatchObject([{ operation: { company: { pk: '601' }, mpn: 'C0805-X7R' } }])
})

test.each([
  ['the likely match', supplier, 'supplier', 'Yageo (#12)', 'Use DigiKey (#602)'],
  [
    'a new company',
    { ...maker, can_create: true },
    'manufacturer',
    'Vishay (#601)',
    'Create Kemet as a new manufacturer',
  ],
] as const)('using %s drops another company picked first', async (_, given, role, other, press) => {
  const { report, server, user } = show(given)
  await pickOption(user, `Use another ${role}`, other)
  expect(report).toHaveBeenLastCalledWith(true, expect.anything())
  if (press.startsWith('Create')) {
    // The simulated server drafts nothing, so only the answer is given.
    vi.spyOn(server, 'edit').mockImplementation(() => server.read())
  }
  await user.click(button(press)!)
  expect(report).toHaveBeenLastCalledWith(false)
})

test('nothing else can be used while a picked company is being saved', async () => {
  const { hold, server, user } = show(supplier)
  await pickOption(user, 'Use another supplier', 'Yageo (#12)')
  const answer = deferred<void>()
  hold(answer.promise)
  await user.click(button('Use this supplier')!)
  expect(button('Use DigiKey (#602)')).toBeDisabled()
  await act(async () => answer.resolve())
  expect(server.read().revision).not.toBe(open.revision)
})

test('a company saved elsewhere isn’t shown as picked here, or replaced unasked', async () => {
  const { savedElsewhere, user } = show(maker)
  savedElsewhere(partSourcing(partA, 'manufacturer'), {
    company: ref(909, 'company'),
    code: 'THEIRS',
  })
  expect(pickerText('Use another manufacturer')).toBe('Choose a manufacturer…')
  await pickOption(user, 'Use another manufacturer', 'Vishay (#601)')
  expect(screen.getByRole('group', { name: /changed since/ })).toHaveTextContent('Yageo, THEIRS')
  expect(button('Use this manufacturer')).toBeDisabled()
})
