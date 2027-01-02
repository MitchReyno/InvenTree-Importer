import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureObservationDto, CaptureSnapshotDto } from '@invimport/contracts'
import { NO_SOURCING, partSourcing, sourcingOf } from '#/edits/part-sourcing'
import { specOf } from '#/records/model'
import { deferred } from '#/test/deferred'
import { maker, observationOf, supplier } from '#/test/inventree-picks'
import { drawLive } from '#/test/live-batch'
import { listedOptions, picker, pickerText, pickOption } from '#/test/picker'
import { chooses, draftedRecord, id, partA, readBatch, ref, withDrafts } from '#/test/records-stage'
import { SourcingEditor } from './SourcingEditor'

type Role = 'manufacturer' | 'supplier'

const yageo = ref(909, 'company')
const digikey = ref(911, 'company')
const DRAFT = id(950)

const drafted = withDrafts(
  readBatch,
  draftedRecord({ draft_id: DRAFT, kind: 'manufacturer', value: { name: 'Kemet' } }),
)

/** Part A without a company in either role. */
const bare = (batch: CaptureSnapshotDto) =>
  chooses(batch, partA, {
    mode: 'create',
    spec: { ...specOf(batch, partA)!, manufacturer: null, supplier: null },
  })

function show(role: Role, start = readBatch, inventree?: Parameters<typeof drawLive>[2]) {
  return drawLive(
    (batch) => {
      const spec = specOf(batch, partA)
      return (
        <SourcingEditor
          batch={batch}
          partId={partA}
          role={role}
          shown={spec ? sourcingOf(spec, role) : NO_SOURCING}
          disabled={false}
          report={vi.fn()}
        />
      )
    },
    start,
    inventree,
  )
}

const button = (name: string | RegExp) => screen.getByRole('button', { name })

const box = (name: string) => screen.getByRole('textbox', { name })

test('a supplier part is saved over the one it replaces', async () => {
  const user = userEvent.setup()
  const { changes } = show('supplier')
  expect(screen.queryByRole('group', { name: /changed since/ })).toBeNull()
  expect(button('Save')).toBeDisabled()
  await pickOption(user, 'Supplier', 'DigiKey (#602)')
  await user.clear(box('SKU'))
  expect(button('Save')).toBeDisabled()
  await user.type(box('SKU'), ' DK-1 ')
  await user.click(button('Save'))
  expect(changes()).toEqual([
    {
      kind: 'record',
      target: { kind: 'supplier_part', part_subject_id: partA },
      operation: {
        op: 'set_sku',
        company: digikey,
        sku: 'DK-1',
        base: { company: yageo, sku: 'S-47' },
      },
    },
  ])
})

test('a manufacturer part can use a manufacturer the batch drafted', async () => {
  const user = userEvent.setup()
  const { changes } = show('manufacturer', bare(drafted))
  const add = button('Add manufacturer part')
  await user.type(box('MPN'), 'C-1')
  // A code with no company can't be saved.
  expect(add).toBeDisabled()
  await pickOption(user, 'Manufacturer', 'Kemet (new)')
  await user.click(add)
  expect(changes()).toEqual([
    {
      kind: 'record',
      target: { kind: 'manufacturer_part', part_subject_id: partA },
      operation: {
        op: 'set_mpn',
        company: { draft_id: DRAFT, kind: 'manufacturer' },
        mpn: 'C-1',
        base: null,
      },
    },
  ])
})

test.each([
  ['supplier', 'Supplier', ['Yageo (#12)', 'DigiKey (#602)']],
  ['manufacturer', 'Manufacturer', ['Yageo (#12)', 'Vishay (#601)', 'Kemet (new)']],
] as const)('only companies that can be a %s are offered', async (role, name, offered) => {
  show(role, drafted)
  await userEvent.click(picker(name))
  expect(listedOptions()).toEqual(['Not chosen', ...offered])
})

test('a change saved elsewhere names the company and code it is now', async () => {
  const { savedElsewhere } = show('supplier')
  await userEvent.type(box('SKU'), '-X')
  savedElsewhere(partSourcing(partA, 'supplier'), { company: digikey, code: 'DK-9' })
  expect(
    screen.getByRole('group', { name: 'Supplier and SKU changed since you started editing' }),
  ).toHaveTextContent('now DigiKey, DK-9.')
  expect(button('Save')).toBeDisabled()
})

test('a manufacturer changed elsewhere is named with its MPN', async () => {
  const { savedElsewhere } = show('manufacturer')
  await userEvent.type(box('MPN'), '-X')
  savedElsewhere(partSourcing(partA, 'manufacturer'), {
    company: ref(910, 'company'),
    code: 'V-1',
  })
  expect(
    screen.getByRole('group', { name: 'Manufacturer and MPN changed since you started editing' }),
  ).toHaveTextContent('now Vishay, V-1.')
})

const mouser = supplier('700', 'Mouser')

test.each([
  ['supplier', mouser, 'Supplier', 'SKU', 'Add supplier part', 'set_sku'],
  [
    'manufacturer',
    maker('701', 'Nexperia'),
    'Manufacturer',
    'MPN',
    'Add manufacturer part',
    'set_mpn',
  ],
] as const)(
  'a %s found in InvenTree is added with its number',
  async (role, record, label, code, add, op) => {
    const user = userEvent.setup()
    const { changes } = show(role, bare(readBatch), { inventree: [record] })
    await pickOption(user, label, `${record.name} (#${record.pk})`)
    await user.type(box(code), 'X-1')
    await user.click(button(add))
    expect(changes()).toMatchObject([
      { operation: { op, company: { model: 'company', pk: record.pk }, base: null } },
    ])
  },
)

/** The supplier form, with Mouser picked and its read left to the test. */
async function reading() {
  const slow = deferred<CaptureObservationDto | null>()
  const user = userEvent.setup()
  const page = show('supplier', readBatch, { inventree: [mouser], read: () => slow.promise })
  await pickOption(user, 'Supplier', 'Mouser (#700)')
  return { ...page, user, slow }
}

test('a part isn’t saved while its company is being read, and keeps the number typed meanwhile', async () => {
  const { user, slow, changes } = await reading()
  await user.type(box('SKU'), 'M-1')
  expect(button('Save')).toBeDisabled()
  await act(async () => slow.resolve(observationOf(mouser, readBatch)))
  await user.click(button('Save'))
  expect(changes()).toMatchObject([{ operation: { company: { pk: '700' }, sku: 'S-47M-1' } }])
})

const theirs = { company: yageo, code: 'THEIRS-1' }

test('a supplier saved elsewhere while one is read is shown, and never saved over unasked', async () => {
  const { user, slow, changes, savedElsewhere } = await reading()
  savedElsewhere(partSourcing(partA, 'supplier'), theirs)
  expect(box('SKU')).toHaveValue('S-47')
  await act(async () => slow.resolve(observationOf(mouser, readBatch)))
  expect(
    screen.getByRole('group', { name: 'Supplier and SKU changed since you started editing' }),
  ).toHaveTextContent('THEIRS-1')
  expect(button('Save')).toBeDisabled()
  await user.click(button('Keep mine'))
  await user.click(button('Save'))
  expect(changes()).toMatchObject([
    { operation: { company: { pk: '700' }, sku: 'S-47', base: { sku: 'THEIRS-1' } } },
  ])
})

test.each(['can’t be read', 'is given up for the one shown'])(
  'a supplier saved elsewhere is shown when the pick %s, as nothing was changed here',
  async (how) => {
    const { user, slow, savedElsewhere } = await reading()
    savedElsewhere(partSourcing(partA, 'supplier'), theirs)
    if (how === 'can’t be read') {
      await act(async () => slow.resolve(null))
    } else {
      await pickOption(user, 'Supplier', 'Yageo (#12)')
    }
    expect(screen.queryByRole('group', { name: /changed since/ })).toBeNull()
    expect(pickerText('Supplier')).toBe('Yageo (#12)')
    expect(box('SKU')).toHaveValue('THEIRS-1')
    expect(button('Save')).toBeDisabled()
  },
)
