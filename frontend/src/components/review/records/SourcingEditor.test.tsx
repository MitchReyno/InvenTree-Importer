import { act, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, test, vi } from 'vitest'
import type { CaptureObservationDto, CaptureSnapshotDto } from '@invimport/contracts'
import { nextCapture } from '@invimport/contracts/testing'
import { deferred } from '#/test/deferred'
import { listedOptions, picker, pickerText, pickOption } from '#/test/picker'
import { batch, context, id, partA, partB, readBatch, ref } from '#/test/records-stage'
import { maker, observationOf, renderGaining, supplier } from '#/test/inventree-picks'
import { render } from '#/test/render'
import type { Save } from './draft'
import { SourcingEditor } from './SourcingEditor'

type Props = Parameters<typeof SourcingEditor>[0]

const yageo = ref(909, 'company')
const DRAFT = id(950)
const drafted = {
  ...batch,
  catalogue_drafts: [
    {
      draft_id: DRAFT,
      kind: 'manufacturer',
      value: { name: 'Kemet', website: null, description: null },
    },
  ],
} as unknown as CaptureSnapshotDto

function show(props: Partial<Props>) {
  const save = vi.fn<Save>(async () => true)

  const editor = (next: Partial<Props>) => (
    <SourcingEditor
      batch={batch}
      partId={partA}
      role="supplier"
      current={{ company: yageo, code: 'S-47' }}
      save={save}
      disabled={false}
      report={vi.fn()}
      {...props}
      {...next}
    />
  )

  const view = render(editor({}))

  return { save, savedElsewhere: (next: Partial<Props>) => view.rerender(editor(next)) }
}

test('a supplier part is saved over the one it replaces', async () => {
  const user = userEvent.setup()
  const { save } = show({})
  expect(screen.queryByRole('group', { name: /changed since/ })).toBeNull()
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  await pickOption(user, 'Supplier', 'DigiKey (#602)')
  const sku = screen.getByRole('textbox', { name: 'SKU' })
  await user.clear(sku)
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  await user.type(sku, ' DK-1 ')
  await user.click(screen.getByRole('button', { name: 'Save' }))

  expect(save.mock.calls).toEqual([
    [
      {
        kind: 'record',
        target: { kind: 'supplier_part', part_subject_id: partA },
        operation: {
          op: 'set_sku',
          company: ref(911, 'company'),
          sku: 'DK-1',
          base: { company: yageo, sku: 'S-47' },
        },
      },
    ],
  ])
})

test('a manufacturer part can use a manufacturer the batch drafted', async () => {
  const user = userEvent.setup()
  const { save } = show({ role: 'manufacturer', batch: drafted, partId: partB, current: null })
  const add = screen.getByRole('button', { name: 'Add manufacturer part' })
  await user.type(screen.getByRole('textbox', { name: 'MPN' }), 'C-1')
  // A code with no company can't be saved.
  expect(add).toBeDisabled()
  await pickOption(user, 'Manufacturer', 'Kemet (new)')
  await user.click(add)

  expect(save.mock.calls).toEqual([
    [
      {
        kind: 'record',
        target: { kind: 'manufacturer_part', part_subject_id: partB },
        operation: {
          op: 'set_mpn',
          company: { draft_id: DRAFT, kind: 'manufacturer' },
          mpn: 'C-1',
          base: null,
        },
      },
    ],
  ])
})

test.each([
  ['supplier', 'Supplier', ['Yageo (#12)', 'DigiKey (#602)']],
  ['manufacturer', 'Manufacturer', ['Yageo (#12)', 'Vishay (#601)', 'Kemet (new)']],
] as const)('only companies that can be a %s are offered', async (role, name, offered) => {
  show({ role, batch: drafted })
  await userEvent.click(picker(name))
  expect(listedOptions()).toEqual(['Not chosen', ...offered])
})

test('a change saved elsewhere names the company and code it is now', async () => {
  const { savedElsewhere } = show({})
  await userEvent.type(screen.getByRole('textbox', { name: 'SKU' }), '-X')
  savedElsewhere({ current: { company: ref(911, 'company'), code: 'DK-9' } })
  expect(
    screen.getByRole('group', { name: 'Supplier and SKU changed since you started editing' }),
  ).toHaveTextContent('now DigiKey, DK-9.')
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()

  savedElsewhere({ current: null })
  expect(screen.getByText(/now empty\./)).toBeVisible()
})

test('a manufacturer changed elsewhere is named with its MPN', async () => {
  const { savedElsewhere } = show({ role: 'manufacturer' })
  await userEvent.type(screen.getByRole('textbox', { name: 'MPN' }), '-X')
  savedElsewhere({ role: 'manufacturer', current: { company: ref(910, 'company'), code: 'V-1' } })
  expect(
    screen.getByRole('group', { name: 'Manufacturer and MPN changed since you started editing' }),
  ).toHaveTextContent('now Vishay, V-1.')
})

const mouser = supplier('700', 'Mouser')

/** A batch of Part A alone, with no company of either role, and none read. */
const empty = {
  ...batch,
  lots: [],
  target_context_id: context,
  observations: batch.observations.filter(({ model }) => model !== 'company'),
  parts: batch.parts
    .filter((part) => part.id === partA)
    .map((part) =>
      part.choice.mode === 'create'
        ? {
            ...part,
            choice: {
              ...part.choice,
              spec: { ...part.choice.spec, manufacturer: null, supplier: null },
            },
          }
        : part,
    ),
} as CaptureSnapshotDto

/** Part A’s editor for a role it has no company of. */
function inventreeEditor(
  role: Props['role'],
  given: Pick<Parameters<typeof renderGaining>[1], 'inventree' | 'read'>,
) {
  const save = vi.fn<Save>(async () => true)
  const view = renderGaining(
    (shown) => (
      <SourcingEditor
        batch={shown}
        partId={partA}
        role={role}
        current={null}
        save={save}
        disabled={false}
        report={vi.fn()}
      />
    ),
    { batch: empty, ...given },
  )
  return { ...view, save }
}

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
    const { user, save } = inventreeEditor(role, { inventree: [record] })
    await pickOption(user, label, `${record.name} (#${record.pk})`)
    await user.type(screen.getByRole('textbox', { name: code }), 'X-1')
    await user.click(screen.getByRole('button', { name: add }))
    expect(save.mock.calls[0]?.[0]).toMatchObject({
      operation: { op, company: { model: 'company', pk: record.pk }, base: null },
    })
  },
)

test('a part isn’t saved while its company is being read, and keeps the number typed meanwhile', async () => {
  const slow = deferred<CaptureObservationDto | null>()
  const { user, save } = inventreeEditor('supplier', {
    inventree: [mouser],
    read: () => slow.promise,
  })
  await pickOption(user, 'Supplier', 'Mouser (#700)')
  await user.type(screen.getByRole('textbox', { name: 'SKU' }), 'M-1')
  const add = screen.getByRole('button', { name: 'Add supplier part' })
  expect(add).toBeDisabled()
  await act(async () => slow.resolve(observationOf(mouser, empty)))
  await user.click(add)
  expect(save.mock.calls[0]?.[0]).toMatchObject({
    operation: { company: { pk: '700' }, sku: 'M-1' },
  })
})

/** Part A’s supplier editor, with Mouser still being read when someone else saves another SKU. */
async function savedElsewhereDuringRead() {
  const slow = deferred<CaptureObservationDto | null>()
  const save = vi.fn<Save>(async () => true)

  const supplierOf = (shown: CaptureSnapshotDto) => {
    const part = shown.parts.find((item) => item.id === partA)
    const spec = part?.choice.mode === 'create' ? part.choice.spec : null
    return spec?.supplier ? { company: spec.supplier.company, code: spec.supplier.sku } : null
  }

  const { user, change } = renderGaining(
    (shown) => (
      <SourcingEditor
        batch={shown}
        partId={partA}
        role="supplier"
        current={supplierOf(shown)}
        save={save}
        disabled={false}
        report={vi.fn()}
      />
    ),
    { batch: readBatch, inventree: [mouser], read: () => slow.promise },
  )

  const sku = () => screen.getByRole('textbox', { name: 'SKU' })

  const before = (sku() as HTMLInputElement).value
  const shown = pickerText('Supplier')
  await pickOption(user, 'Supplier', 'Mouser (#700)')
  change((now) =>
    nextCapture(now, { events: 1, batch: 1, parts: { [partA]: 1 } }, (read) => ({
      ...read,
      parts: read.parts.map((part) =>
        part.id === partA && part.choice.mode === 'create' && part.choice.spec.supplier
          ? {
              ...part,
              choice: {
                ...part.choice,
                spec: {
                  ...part.choice.spec,
                  supplier: { ...part.choice.spec.supplier, sku: 'THEIRS-1' },
                },
              },
            }
          : part,
      ),
    })),
  )
  expect(sku()).toHaveValue(before)
  return { user, save, slow, sku, before, shown }
}

const asked = () =>
  screen.getByRole('group', { name: 'Supplier and SKU changed since you started editing' })

test('a supplier saved elsewhere while one is read is shown, and never saved over unasked', async () => {
  const { user, save, slow, before } = await savedElsewhereDuringRead()
  await act(async () => slow.resolve(observationOf(mouser, batch)))
  expect(asked()).toHaveTextContent('THEIRS-1')
  expect(screen.getByRole('button', { name: 'Save' })).toBeDisabled()
  await user.click(screen.getByRole('button', { name: /^Keep/ }))
  await user.click(screen.getByRole('button', { name: 'Save' }))
  expect(save.mock.calls[0]?.[0]).toMatchObject({
    operation: { company: { pk: '700' }, sku: before, base: { sku: 'THEIRS-1' } },
  })
})

test.each(['can’t be read', 'is given up for the one shown'])(
  'a supplier saved elsewhere is asked about when the pick %s',
  async (how) => {
    const { user, slow, sku, before, shown } = await savedElsewhereDuringRead()
    if (how === 'can’t be read') {
      await act(async () => slow.resolve(null))
    } else {
      await pickOption(user, 'Supplier', shown!)
    }
    expect(asked()).toHaveTextContent('THEIRS-1')
    expect(pickerText('Supplier')).toBe(shown)
    expect(sku()).toHaveValue(before)
  },
)
